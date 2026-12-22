import { signV4, sha256Hex } from "@storage-hub-worker/adapters/sigv4";
import { S3Adapter } from "@storage-hub-worker/adapters/s3";
import { DriveAdapter } from "@storage-hub-worker/adapters/gdrive";
import { readFirst, writeCopies } from "@storage-hub-worker/adapters/copies";
import type { StorageAdapter, StoredObject } from "@storage-hub-worker/adapters/types";
import { handleSpikeCorrupt, handleSpikeRead, handleSpikeScrub, handleSpikeWrite } from "@storage-hub-worker/spike";

const enc = new TextEncoder();

describe("SigV4", () => {
  // AWS's published GetObject example (sig-v4-header-based-auth.html).
  it("reproduces the AWS GET Object example signature", async () => {
    const headers = await signV4({
      method: "GET",
      url: new URL("https://examplebucket.s3.amazonaws.com/test.txt"),
      headers: { range: "bytes=0-9" },
      payloadHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      region: "us-east-1",
      amzDate: "20130524T000000Z",
    });
    expect(headers.authorization).toBe(
      "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, " +
        "SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, " +
        "Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
    );
  });
});

/** An in-memory S3: stores PUTs, answers GET/HEAD/DELETE, checks a signature is present. */
function fakeS3() {
  const objects = new Map<string, { body: Uint8Array; etag: string }>();
  const fetchFn = async (url: string, init?: RequestInit): Promise<Response> => {
    const h = new Headers(init?.headers);
    if (!h.get("authorization")?.startsWith("AWS4-HMAC-SHA256 ")) return new Response("unsigned", { status: 403 });
    const key = new URL(url).pathname;
    switch (init?.method) {
      case "PUT": {
        const body = init.body as Uint8Array;
        const etag = (await sha256Hex(body)).slice(0, 32);
        objects.set(key, { body, etag });
        return new Response(null, { status: 200, headers: { etag: `"${etag}"` } });
      }
      case "GET": {
        const o = objects.get(key);
        return o ? new Response(o.body, { status: 200 }) : new Response(null, { status: 404 });
      }
      case "HEAD": {
        const o = objects.get(key);
        return o ? new Response(null, { status: 200, headers: { etag: `"${o.etag}"`, "content-length": String(o.body.byteLength) } }) : new Response(null, { status: 404 });
      }
      case "DELETE":
        objects.delete(key);
        return new Response(null, { status: 204 });
    }
    return new Response(null, { status: 405 });
  };
  return { objects, fetchFn };
}

describe("S3Adapter", () => {
  const cfg = { endpoint: "https://acc.r2.cloudflarestorage.com", bucket: "photos", region: "auto", accessKeyId: "k", secretAccessKey: "s", rootPath: "lib" };

  it("puts, heads, gets and deletes under the root path", async () => {
    const s3 = fakeS3();
    const a = new S3Adapter(cfg, s3.fetchFn);
    const stored = await a.put("2026/a.jpg", enc.encode("hello"), "image/jpeg");
    expect(stored.path).toBe("lib/2026/a.jpg");
    expect(s3.objects.has("/photos/lib/2026/a.jpg")).toBe(true);
    expect((await a.head(stored.path))?.providerChecksum).toBe(stored.providerChecksum);
    expect(await (await a.get(stored.path))!.text()).toBe("hello");
    await a.delete(stored.path);
    expect(await a.get(stored.path)).toBeNull();
    expect(await a.head(stored.path)).toBeNull();
  });

  it("raises on a provider error", async () => {
    const a = new S3Adapter(cfg, async () => new Response("no", { status: 403 }));
    await expect(a.put("x", enc.encode("y"), "text/plain")).rejects.toThrow(/put failed \(403\)/);
  });
});

function fakeDrive() {
  const files = new Map<string, { body: string; md5: string; trashed?: boolean }>();
  let tokenCalls = 0;
  const fetchFn = async (url: string, init?: RequestInit): Promise<Response> => {
    if (url.startsWith("https://oauth2.googleapis.com/token")) {
      tokenCalls++;
      return Response.json({ access_token: "ya29.test" });
    }
    if (new Headers(init?.headers).get("authorization") !== "Bearer ya29.test") return new Response(null, { status: 401 });
    const u = new URL(url);
    const up = /^\/upload\/drive\/v3\/files\/([^/]+)$/.exec(u.pathname);
    if (up && init?.method === "PATCH") {
      const body = new TextDecoder().decode(init.body as Uint8Array);
      files.set(up[1]!, { body, md5: `md5-${body}` });
      return Response.json({ id: up[1], md5Checksum: `md5-${body}`, size: String(body.length) });
    }
    if (u.pathname === "/upload/drive/v3/files" && init?.method === "POST") {
      const id = `file${files.size + 1}xxxxxxxx`;
      const raw = new TextDecoder().decode(init.body as Uint8Array);
      const body = raw.split("\r\n\r\n")[2]!.split("\r\n--")[0]!;
      files.set(id, { body, md5: `md5-${body.length}` });
      return Response.json({ id, md5Checksum: `md5-${body.length}`, size: String(body.length) });
    }
    const m = /^\/drive\/v3\/files\/([^/]+)$/.exec(u.pathname);
    const f = m ? files.get(m[1]!) : undefined;
    if (init?.method === "DELETE") {
      if (m) files.delete(m[1]!);
      return new Response(null, { status: 204 });
    }
    if (!f) return new Response(null, { status: 404 });
    if (u.searchParams.get("alt") === "media") return new Response(f.body);
    return Response.json({ id: m![1], md5Checksum: f.md5, size: String(f.body.length), trashed: f.trashed ?? false });
  };
  return { files, fetchFn, tokenCalls: () => tokenCalls };
}

describe("DriveAdapter", () => {
  const refresh = { clientId: "c", clientSecret: "s", refreshToken: "r" };

  it("refreshes once, uploads into the folder, reads md5 back, downloads and deletes", async () => {
    const d = fakeDrive();
    const a = new DriveAdapter({ folderId: "folder1", refresh }, d.fetchFn);
    const stored = await a.put("2026/a.jpg", enc.encode("hello"), "image/jpeg");
    expect(stored).toMatchObject({ checksumKind: "md5", providerChecksum: "md5-5", sizeBytes: 5 });
    expect((await a.head(stored.path))?.providerChecksum).toBe("md5-5");
    expect(await (await a.get(stored.path))!.text()).toBe("hello");
    await a.delete(stored.path);
    expect(await a.head(stored.path)).toBeNull();
    expect(d.tokenCalls()).toBe(1);
  });

  it("treats a trashed file as missing", async () => {
    const d = fakeDrive();
    const a = new DriveAdapter({ folderId: "f", accessToken: "ya29.test" }, d.fetchFn);
    const stored = await a.put("k", enc.encode("x"), "text/plain");
    d.files.get(stored.path)!.trashed = true;
    expect(await a.head(stored.path)).toBeNull();
  });

  it("refuses a path that is not a Drive file id", async () => {
    const a = new DriveAdapter({ folderId: "f", accessToken: "ya29.test" }, fakeDrive().fetchFn);
    await expect(a.get("../etc/passwd")).rejects.toThrow(/invalid Drive file id/);
  });
});

/** An adapter with a fixed delay and optional failure, for the race. */
function memAdapter(label: string, delayMs: number, fail = false): StorageAdapter & { store: Map<string, Uint8Array> } {
  const store = new Map<string, Uint8Array>();
  const wait = () => new Promise((r) => setTimeout(r, delayMs));
  return {
    provider: "mem",
    label,
    store,
    async put(key: string, body: Uint8Array): Promise<StoredObject> {
      await wait();
      if (fail) throw new Error("down");
      store.set(key, body);
      return { path: key, providerChecksum: "x", checksumKind: "sha256", sizeBytes: body.byteLength };
    },
    async get(path: string) {
      await wait();
      if (fail) throw new Error("down");
      const b = store.get(path);
      return b ? new Response(b) : null;
    },
    async head(path: string) {
      const b = store.get(path);
      return b ? { path, providerChecksum: "x", checksumKind: "sha256" as const, sizeBytes: b.byteLength } : null;
    },
    async delete(path: string) {
      store.delete(path);
    },
    async overwrite(path: string, body: Uint8Array): Promise<StoredObject> {
      store.set(path, body);
      return { path, providerChecksum: "x", checksumKind: "sha256", sizeBytes: body.byteLength };
    },
  };
}

describe("two copies", () => {
  it("writes to every adapter and reports each", async () => {
    const a = memAdapter("a", 1);
    const b = memAdapter("b", 1, true);
    const out = await writeCopies([a, b], "k", enc.encode("x"), "text/plain");
    expect(out.map((r) => r.ok)).toEqual([true, false]);
  });

  it("reads from whichever replica answers first", async () => {
    const slow = memAdapter("slow", 60);
    const fast = memAdapter("fast", 5);
    slow.store.set("k", enc.encode("bytes"));
    fast.store.set("k", enc.encode("bytes"));
    const w = await readFirst([{ adapter: slow, path: "k" }, { adapter: fast, path: "k" }]);
    expect(w.connection).toBe("fast");
    expect(await w.response.text()).toBe("bytes");
  });

  it("falls through to a slower replica when the fast one has lost the file", async () => {
    const slow = memAdapter("slow", 20);
    const fast = memAdapter("fast", 1);
    slow.store.set("k", enc.encode("bytes"));
    const w = await readFirst([{ adapter: fast, path: "k" }, { adapter: slow, path: "k" }]);
    expect(w.connection).toBe("slow");
  });
});

describe("spike routes", () => {
  const env = { ENVIRONMENT: "test" };

  it("409s when no connection is configured", async () => {
    const res = await handleSpikeWrite(new Request("https://h/", { method: "POST", body: "x" }), env, "r", []);
    expect(res.status).toBe(409);
  });

  it("writes two copies and reads one back", async () => {
    const adapters = [memAdapter("r2", 10), memAdapter("drive", 1)];
    const w = await handleSpikeWrite(new Request("https://h/", { method: "POST", body: "photo", headers: { "content-type": "image/jpeg" } }), env, "r", adapters);
    expect(w.status).toBe(201);
    const body = (await w.json()) as { data: { id: string; copies: string } };
    expect(body.data.copies).toBe("2 of 2");
    const r = await handleSpikeRead(body.data.id, env, "r", adapters);
    expect(r.status).toBe(200);
    expect(r.headers.get("x-pixelroll-replica")).toBe("drive");
    expect(await r.text()).toBe("photo");
  });

  it("207s when one copy fails", async () => {
    const adapters = [memAdapter("r2", 1), memAdapter("drive", 1, true)];
    const w = await handleSpikeWrite(new Request("https://h/", { method: "POST", body: "photo" }), env, "r", adapters);
    expect(w.status).toBe(207);
  });

  it("400s a garbled copy id", async () => {
    const r = await handleSpikeRead("!!!", env, "r", [memAdapter("a", 1)]);
    expect(r.status).toBe(400);
  });
});

describe("scrub", () => {
  const env = { ENVIRONMENT: "test" };
  const asJson = async (r: Response) => ((await r.json()) as { data: Record<string, unknown> }).data;

  async function twoCopies() {
    const s3 = fakeS3();
    const drive = fakeDrive();
    const adapters = [
      new S3Adapter({ endpoint: "https://acc.r2.cloudflarestorage.com", bucket: "b", region: "auto", accessKeyId: "k", secretAccessKey: "s", label: "r2" }, s3.fetchFn),
      new DriveAdapter({ folderId: "f", accessToken: "ya29.test", label: "drive" }, drive.fetchFn),
    ];
    const w = await handleSpikeWrite(new Request("https://h/", { method: "POST", body: "original-bytes" }), env, "r", adapters);
    const id = ((await asJson(w)).id) as string;
    return { s3, drive, adapters, id };
  }

  it("verifies two healthy copies", async () => {
    const { adapters, id } = await twoCopies();
    const out = await asJson(await handleSpikeScrub(id, true, env, "r", adapters));
    expect(out.copies).toBe("2 of 2 verified");
    expect(out.replicaState).toBe("ok");
  });

  it("detects a corrupted Drive copy by its md5Checksum", async () => {
    const { adapters, id } = await twoCopies();
    const c = await handleSpikeCorrupt(id, { connection: "drive" }, env, "r", adapters);
    expect(c.status).toBe(200);
    const out = await asJson(await handleSpikeScrub(id, false, env, "r", adapters));
    const results = out.results as { connection: string; state: string }[];
    expect(results.find((r) => r.connection === "drive")!.state).toBe("mismatch");
    expect(results.find((r) => r.connection === "r2")!.state).toBe("ok");
    expect(out.replicaState).toBe("last_copy");
  });

  it("detects a corrupted R2 copy by its ETag", async () => {
    const { adapters, id } = await twoCopies();
    await handleSpikeCorrupt(id, { connection: "r2" }, env, "r", adapters);
    const out = await asJson(await handleSpikeScrub(id, false, env, "r", adapters));
    expect((out.results as { connection: string; state: string }[]).find((r) => r.connection === "r2")!.state).toBe("mismatch");
  });

  it("reports a deleted copy as missing", async () => {
    const { s3, adapters, id } = await twoCopies();
    s3.objects.clear();
    const out = await asJson(await handleSpikeScrub(id, false, env, "r", adapters));
    expect((out.results as { connection: string; state: string }[]).find((r) => r.connection === "r2")!.state).toBe("missing");
  });

  it("needs the deep pass when the provider checksum cannot see the change", async () => {
    const a = memAdapter("a", 0);
    const w = await handleSpikeWrite(new Request("https://h/", { method: "POST", body: "same-size" }), env, "r", [a]);
    const id = (await asJson(w)).id as string;
    await handleSpikeCorrupt(id, { connection: "a" }, env, "r", [a]);
    expect((await asJson(await handleSpikeScrub(id, false, env, "r", [a]))).replicaState).toBe("ok");
    expect((await asJson(await handleSpikeScrub(id, true, env, "r", [a]))).replicaState).toBe("lost");
  });
});
