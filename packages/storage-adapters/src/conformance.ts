import { hashOf } from "./hash.js";
import { writeStream } from "./stream.js";
import { partCount, partSize, type OpenUpload } from "./resumable.js";
import { AdapterError, defaultFetch, type FetchFn, type FileEntry, type StorageAdapter, type StoredObject } from "./types.js";

// The conformance suite every adapter must pass (storage-hub plan, PXH-1): the
// same checks run in Jest against fakes and local servers, and against a real
// account. It has no test framework in it: a check resolves, or throws why not.
//
// Every check writes under its own prefix and removes what it wrote, so it is
// safe to run on an account that holds other files.

export interface ConformanceOptions {
  /** Where to write, e.g. `.pixelroll/conformance-<random>`. */
  prefix?: string;
  /** The same adapter with a credential the provider must refuse. */
  denied?: StorageAdapter;
  /** How long to keep asking a provider whose listings lag its writes. */
  settleMs?: number;
  /** For presigned URLs, which are fetched without the adapter. */
  fetchFn?: FetchFn;
}

export interface ConformanceCheck {
  name: string;
  run(): Promise<void>;
}

export interface ConformanceReport {
  provider: string;
  passed: number;
  failed: number;
  checks: { name: string; ok: boolean; ms: number; detail?: string }[];
}

function assert(cond: unknown, why: string): asserts cond {
  if (!cond) throw new Error(why);
}

/** Deterministic, incompressible-looking bytes, different for each seed. */
export function sampleBytes(size: number, seed = 1): Uint8Array {
  const out = new Uint8Array(size);
  let x = (seed * 2654435761) >>> 0 || 1;
  for (let i = 0; i < size; i++) {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    out[i] = x & 0xff;
  }
  return out;
}

function same(a: Uint8Array, b: Uint8Array): boolean {
  return a.byteLength === b.byteLength && a.every((v, i) => v === b[i]);
}

async function bytesOf(res: Response | null, what: string): Promise<Uint8Array> {
  assert(res, `${what}: expected the object, got null`);
  return new Uint8Array(await res.arrayBuffer());
}

export function conformanceChecks(a: StorageAdapter, opts: ConformanceOptions = {}): ConformanceCheck[] {
  const base = opts.prefix ?? `.pixelroll/conformance-${crypto.randomUUID().slice(0, 8)}`;
  const settleMs = opts.settleMs ?? 0;

  /** Runs a check body with a writer that cleans up after it. */
  const check = (name: string, body: (dir: string, put: (key: string, bytes: Uint8Array, type?: string) => Promise<StoredObject>) => Promise<void>): ConformanceCheck => ({
    name,
    async run() {
      const dir = `${base}/${name.replace(/[^a-z0-9]+/gi, "-").toLowerCase().slice(0, 40)}`;
      const written = new Set<string>();
      try {
        await body(dir, async (key, bytes, type = "application/octet-stream") => {
          const s = await a.put(key, bytes, type);
          written.add(s.path);
          return s;
        });
      } finally {
        for (const p of written) await a.delete(p).catch(() => undefined);
      }
    },
  });

  /** Everything the listing shows under a prefix, page by page. */
  const listAll = async (prefix: string, limit?: number): Promise<{ entries: FileEntry[]; pages: number }> => {
    const entries: FileEntry[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page = await a.list({ prefix, cursor, ...(limit ? { limit } : {}) });
      // Dropbox calls its limit approximate.
      if (limit) assert(page.entries.length <= limit + 5, `a page held ${page.entries.length} entries, over the limit of ${limit}`);
      entries.push(...page.entries);
      cursor = page.cursor;
      assert(++pages <= 200, "the listing never ended");
    } while (cursor);
    return { entries, pages };
  };

  const eventually = async <T>(read: () => Promise<T>, good: (v: T) => boolean): Promise<T> => {
    const until = Date.now() + settleMs;
    for (;;) {
      const v = await read();
      if (good(v) || Date.now() >= until) return v;
      await new Promise((r) => setTimeout(r, Math.min(1000, settleMs / 4)));
    }
  };

  const checks: ConformanceCheck[] = [
    check("put, head and get return the same bytes", async (dir, put) => {
      const body = sampleBytes(70_001, 1);
      const s = await put(`${dir}/a.bin`, body);
      assert(s.path, "put returned no path");
      assert(s.sizeBytes === body.byteLength, `put reported ${s.sizeBytes} bytes, wrote ${body.byteLength}`);
      assert(s.checksumKind === a.capabilities.checksumKind, `put reported a ${s.checksumKind}, the capability says ${a.capabilities.checksumKind}`);
      const h = await a.head(s.path);
      assert(h, "head found nothing after put");
      assert(h.sizeBytes === body.byteLength, `head reported ${h.sizeBytes} bytes`);
      assert(h.providerChecksum === s.providerChecksum, `head's checksum ${h.providerChecksum} is not put's ${s.providerChecksum}`);
      assert(same(await bytesOf(await a.get(s.path), "get"), body), "get returned other bytes");
    }),

    check("the provider's checksum is the one computed here", async (dir, put) => {
      const body = sampleBytes(12_345, 2);
      const s = await put(`${dir}/sum.bin`, body);
      // An ETag need not be a content hash (multipart, encryption at rest).
      if (s.checksumKind === "etag" || s.providerChecksum === null) return;
      const mine = hashOf(s.checksumKind, body);
      assert(s.providerChecksum.toLowerCase() === mine.toLowerCase(), `provider says ${s.providerChecksum}, computed ${mine}`);
    }),

    check("a file is found by the key it was written under", async (dir, put) => {
      // Long enough for Drive to split it over several properties, with what its queries must escape.
      const key = `${dir}/${"a long folder name, it's/".repeat(5)}b.bin`;
      const s = await put(key, sampleBytes(100, 4));
      const f = await eventually(() => a.find(key), (v) => v !== null);
      assert(f?.path === s.path && f.sizeBytes === 100, `find returned ${JSON.stringify(f)}`);
      assert((await a.find(`${key.slice(0, -4)}.txt`)) === null, "find returned a file of another name");
      assert((await a.find(key.slice(0, key.lastIndexOf("/")))) === null, "find returned a folder");
    }),

    check("an empty file", async (dir, put) => {
      const s = await put(`${dir}/empty.txt`, new Uint8Array(), "text/plain");
      assert((await a.head(s.path))?.sizeBytes === 0, "head did not report 0 bytes");
      assert((await bytesOf(await a.get(s.path), "get")).byteLength === 0, "get returned bytes");
    }),

    check("names with spaces, symbols and other scripts", async (dir, put) => {
      const names = ["Été à la plage (1).jpg", "50% + tax & more #2.txt", "写真/2024 年.heic", "it's ~ok~.jpg"];
      for (const [i, n] of names.entries()) {
        const body = sampleBytes(64 + i, 10 + i);
        const s = await put(`${dir}/${n}`, body);
        assert(same(await bytesOf(await a.get(s.path), n), body), `${n}: get returned other bytes`);
      }
      const want = names.map((n) => `${dir}/${n}`.normalize("NFC")).sort();
      const seen = await eventually(async () => (await listAll(`${dir}/`)).entries.map((e) => e.name.normalize("NFC")).sort(), (v) => v.length === want.length);
      assert(JSON.stringify(seen) === JSON.stringify(want), `listed ${JSON.stringify(seen)}`);
    }),

    check("ranged reads return exactly the bytes asked for", async (dir, put) => {
      const body = sampleBytes(10_000, 3);
      const s = await put(`${dir}/range.bin`, body);
      for (const range of [{ offset: 0, length: 1 }, { offset: 1234, length: 4321 }, { offset: 9990 }, { offset: 9000, length: 5000 }]) {
        const got = await bytesOf(await a.get(s.path, { range }), "ranged get");
        const want = body.subarray(range.offset, range.length === undefined ? undefined : range.offset + range.length);
        assert(same(got, want), `range ${JSON.stringify(range)} returned ${got.byteLength} bytes, wanted ${want.byteLength}`);
      }
    }),

    check("overwrite replaces the bytes in place", async (dir, put) => {
      const s = await put(`${dir}/o.bin`, sampleBytes(500, 4));
      const next = sampleBytes(700, 5);
      const o = await a.overwrite(s.path, next, "application/octet-stream");
      assert(o.path === s.path, `overwrite moved the file from ${s.path} to ${o.path}`);
      assert(same(await bytesOf(await a.get(s.path), "get"), next), "get returned the old bytes");
      const h = await a.head(s.path);
      assert(h?.sizeBytes === 700, `head reported ${h?.sizeBytes} bytes`);
      assert(h.providerChecksum === o.providerChecksum, "head's checksum is not overwrite's");
      if (s.providerChecksum) assert(h.providerChecksum !== s.providerChecksum, "the checksum did not change with the bytes");
    }),

    check("what is not there is null, and deleting it is fine", async (dir, put) => {
      const s = await put(`${dir}/gone.bin`, sampleBytes(10, 6));
      await a.delete(s.path);
      assert((await a.head(s.path)) === null, "head found a deleted file");
      assert((await a.get(s.path)) === null, "get found a deleted file");
      assert((await a.get(s.path, { range: { offset: 0, length: 4 } })) === null, "a ranged get found a deleted file");
      await a.delete(s.path);
    }),

    check("a file can be moved to another key", async (dir, put) => {
      const body = sampleBytes(900, 40);
      const s = await put(`${dir}/here (1).bin`, body);
      const m = await a.move(s.path, `${dir}/bin/été 2.bin`);
      try {
        assert(m && m.sizeBytes === 900, `move answered ${JSON.stringify(m)}`);
        assert(same(await bytesOf(await a.get(m.path), "get"), body), "the moved file has other bytes");
        const h = await a.head(m.path);
        assert(h?.providerChecksum === m.providerChecksum, `head's checksum ${h?.providerChecksum} is not move's ${m.providerChecksum}`);
        if (m.path !== s.path) assert((await a.head(s.path)) === null, "it is still where it was");
        assert((await a.find(`${dir}/here (1).bin`)) === null, "it is still found by its old key");
        // Done again, as after a stop.
        const again = await a.move(m.path, `${dir}/bin/été 2.bin`);
        assert(again?.path === m.path, `moved again it is at ${again?.path}`);
      } finally {
        if (m) await a.delete(m.path);
      }
      assert((await a.move(m.path, `${dir}/bin/3.bin`)) === null, "a deleted file was moved");
    }),

    check("listing pages through every file once", async (dir, put) => {
      const want = new Map<string, StoredObject>();
      for (let i = 0; i < 5; i++) {
        const key = `${dir}/${i % 2 ? "odd/deep" : "even"}/f${i}.bin`;
        want.set(key, await put(key, sampleBytes(100 + i, 20 + i)));
      }
      const { entries } = await eventually(() => listAll(`${dir}/`, 2), (v) => v.entries.length === want.size);
      assert(entries.length === want.size, `listed ${entries.length} of ${want.size}: ${entries.map((e) => e.name).join(", ")}`);
      for (const e of entries) {
        const w = want.get(e.name);
        assert(w, `listed ${e.name}, which was not written`);
        assert(e.path === w.path, `${e.name}: listed path ${e.path}, put said ${w.path}`);
        assert(e.sizeBytes === w.sizeBytes, `${e.name}: listed ${e.sizeBytes} bytes, wrote ${w.sizeBytes}`);
        assert(e.providerChecksum === null || w.providerChecksum === null || e.providerChecksum === w.providerChecksum, `${e.name}: listed checksum ${e.providerChecksum}, put said ${w.providerChecksum}`);
      }
    }),

    check("a prefix that matches nothing lists nothing", async (dir) => {
      const { entries } = await listAll(`${dir}/nothing-here/`);
      assert(entries.length === 0, `listed ${entries.length}`);
    }),

    check("keys that would escape the root are refused", async () => {
      for (const key of ["../up.bin", "a/../../up.bin", "/abs.bin", "a//b.bin", ""]) {
        const err = await a.put(key, new Uint8Array([1]), "text/plain").then(() => null, (e: unknown) => e);
        assert(err instanceof AdapterError && err.code === "invalid", `"${key}" was not refused`);
      }
    }),

    check("quota", async () => {
      const q = await a.quota();
      if (!a.capabilities.quotaApi) return assert(q === null, "quota answered, but the capability says the provider has none");
      // A WebDAV server need not know; then it says so with null.
      assert(q && (q.usedBytes === null ? a.provider === "webdav" : q.usedBytes >= 0), `quota answered ${JSON.stringify(q)}`);
      assert(q.totalBytes === null || q.totalBytes > 0, `quota answered ${JSON.stringify(q)}`);
    }),
  ];

  checks.push(
    check("a stream is written whole and proven by its checksum", async (dir) => {
      const body = sampleBytes(300_000, 7);
      const w = await writeStream(a, `${dir}/stream.bin`, new Blob([new Uint8Array(body)]).stream(), { sizeBytes: body.byteLength, contentType: "application/octet-stream" });
      try {
        assert(w.proven !== false, "the provider's checksum says it holds other bytes");
        assert(w.sha256 === hashOf("sha256", body), "the stream was hashed wrong");
        assert(same(await bytesOf(await a.get(w.stored.path), "get"), body), "get returned other bytes");
      } finally {
        await a.delete(w.stored.path);
      }
    }),
  );

  // Drive's names are not unique: two files can have one, so none is ever written over.
  if (a.provider !== "google-drive") {
    checks.push(
      check("an exclusive file never takes the place of another, in one request or in parts", async (dir) => {
        const theirs = sampleBytes(100, 21);
        const there = await a.put(`${dir}/taken.bin`, theirs, "text/plain");
        const refused = async (what: string, write: () => Promise<unknown>) => {
          const err = await write().then(() => null, (e: unknown) => e);
          assert(err instanceof AdapterError && err.code === "conflict", `${what}: ${err === null ? "written over" : String(err)}`);
          const now = await a.find(`${dir}/taken.bin`);
          assert(now && same(await bytesOf(await a.get(now.path), "get"), theirs), `${what}: the other file is not what it was`);
        };
        try {
          await refused("put", () => a.put(`${dir}/taken.bin`, sampleBytes(200, 22), "text/plain", { exclusive: true }));
          if (a.startUpload) {
            const body = sampleBytes(21_000_000, 23);
            await refused("parts", async () => {
              const u = await a.startUpload!(`${dir}/taken.bin`, { sizeBytes: body.byteLength, contentType: "text/plain", exclusive: true });
              try {
                for (let at = 0; at < body.byteLength; at += u.partBytes) await u.write(body.subarray(at, at + u.partBytes));
                await u.complete();
              } catch (err) {
                await u.abort().catch(() => undefined);
                throw err;
              }
            });
          }
          const free = await a.put(`${dir}/free.bin`, theirs, "text/plain", { exclusive: true });
          await a.delete(free.path);
        } finally {
          await a.delete(there.path);
        }
      }),
    );
  }

  assert(a.capabilities.uploadSession === Boolean(a.startUpload), "capabilities.uploadSession does not match startUpload");
  assert(a.capabilities.objectLock === Boolean(a.lock), "capabilities.objectLock does not match lock");
  assert(a.capabilities.presign === Boolean(a.presign), "capabilities.presign does not match presign");

  assert(a.capabilities.delta === Boolean(a.changes), "capabilities.delta does not match changes");
  if (a.changes) {
    checks.push(
      check("changes since a cursor show what was written and removed", async (dir, put) => {
        const start = await a.changes!(null);
        assert(start.changed.length === 0 && start.removed.length === 0 && start.cursor, "a first call must return only a cursor");
        /** Follows the cursor until `done`, keeping the newest word on each path. */
        const follow = async (from: string, done: (now: Map<string, FileEntry>, gone: Set<string>) => boolean) => {
          const now = new Map<string, FileEntry>();
          const gone = new Set<string>();
          let cursor = from;
          const until = Date.now() + settleMs;
          for (;;) {
            const page = await a.changes!(cursor);
            for (const e of page.changed) now.set(e.path, e);
            for (const r of page.removed) {
              if ("path" in r) now.delete(r.path);
              else for (const p of [...now.keys()]) if (p.startsWith(r.pathPrefix)) now.delete(p);
              gone.add("path" in r ? r.path : r.pathPrefix);
            }
            cursor = page.cursor;
            if (page.more) continue;
            if (done(now, gone) || Date.now() >= until) return { now, gone, cursor };
            await new Promise((r) => setTimeout(r, Math.min(1000, settleMs / 4)));
          }
        };
        const kept = await put(`${dir}/kept.bin`, sampleBytes(100, 30));
        const dropped = await put(`${dir}/dropped.bin`, sampleBytes(100, 31));
        const first = await follow(start.cursor, (now) => now.has(kept.path) && now.has(dropped.path));
        assert(first.now.get(kept.path)?.name === `${dir}/kept.bin`, "the written file is not among the changes");
        assert(first.now.has(dropped.path), "the second written file is not among the changes");
        await a.delete(dropped.path);
        const second = await follow(first.cursor, (_now, gone) => gone.size > 0);
        assert(second.gone.has(dropped.path), "the deleted file is not among the removals");
        assert(!second.gone.has(kept.path), "a file that is still there is among the removals");
      }),
    );
  }

  if (a.startUpload) {
    const type = "application/octet-stream";
    checks.push(
      check("a file in several parts is published whole", async (dir) => {
        const probe = await a.startUpload!(`${dir}/size.bin`, { sizeBytes: 20 * 1024 * 1024, contentType: type });
        await probe.abort();
        const body = sampleBytes(probe.partBytes * 2 + 12_345, 8);
        const w = await writeStream(a, `${dir}/parts.bin`, new Blob([new Uint8Array(body)]).stream(), { sizeBytes: body.byteLength, contentType: type });
        try {
          assert(w.proven !== false, "the provider's checksum says it holds other bytes");
          assert(w.stored.sizeBytes === body.byteLength, `reported ${w.stored.sizeBytes} bytes, wrote ${body.byteLength}`);
          const h = await a.head(w.stored.path);
          assert(h?.sizeBytes === body.byteLength, `head reported ${h?.sizeBytes} bytes`);
          assert(h.providerChecksum === w.stored.providerChecksum, "head's checksum is not the upload's");
          assert(hashOf("sha256", await bytesOf(await a.get(w.stored.path), "get")) === w.sha256, "get returned other bytes");
        } finally {
          await a.delete(w.stored.path);
        }
      }),
      check("an aborted upload leaves nothing", async (dir) => {
        const u = await a.startUpload!(`${dir}/aborted.bin`, { sizeBytes: 20 * 1024 * 1024, contentType: type });
        await u.write(sampleBytes(u.partBytes, 9));
        await u.abort();
        const { entries } = await listAll(`${dir}/`);
        assert(entries.length === 0, `the listing shows ${entries.map((e) => e.name).join(", ")}`);
      }),
    );
  }

  if (a.resumable) {
    const r = a.resumable;
    const fetchFn = opts.fetchFn ?? defaultFetch;
    /** As it comes back from a database, in another invocation. */
    const stored = (u: OpenUpload): OpenUpload => JSON.parse(JSON.stringify(u)) as OpenUpload;
    const opened = async (key: string, parts: number, seed: number): Promise<{ u: OpenUpload; body: Uint8Array }> => {
      const probe = await r.open(`${key}.probe`, { sizeBytes: 40 * 1024 * 1024, contentType: "application/octet-stream" });
      await r.cancel(probe);
      const body = sampleBytes(probe.partBytes * (parts - 1) + 54_321, seed);
      return { u: await r.open(key, { sizeBytes: body.byteLength, contentType: "application/octet-stream" }), body };
    };
    const part = (u: OpenUpload, body: Uint8Array, n: number) => body.subarray((n - 1) * u.partBytes, (n - 1) * u.partBytes + partSize(u, n));
    checks.push(
      check("an upload goes on after every interruption, and is published once", async (dir) => {
        const start = await opened(`${dir}/resumed.bin`, 3, 21);
        let u = start.u;
        try {
          assert(partCount(u) === 3, `the upload has ${partCount(u)} parts`);
          assert((await r.held(stored(u)))?.bytes === 0, "it holds bytes before any were sent");
          const early = await r.finish(stored(u)).then(() => null, (e: unknown) => e);
          assert(early instanceof AdapterError, "an upload without its bytes was published");
          for (let n = 1; n <= 3; n++) {
            u = stored(await r.append(stored(u), (n - 1) * u.partBytes, part(u, start.body, n)));
            assert((await r.held(stored(u)))?.bytes === Math.min(n * u.partBytes, start.body.byteLength), `after part ${n} it holds ${(await r.held(u))?.bytes} bytes`);
            // The answer was lost, so the same part is sent again.
            u = stored(await r.append(stored(u), (n - 1) * u.partBytes, part(u, start.body, n)));
          }
          const kind = a.capabilities.checksumKind;
          const sums = { sha1: hashOf("sha1", start.body), own: kind === "etag" ? null : hashOf(kind, start.body) };
          const first = await r.finish(stored(u), sums);
          assert(first.sizeBytes === start.body.byteLength, `finish reported ${first.sizeBytes} bytes, sent ${start.body.byteLength}`);
          const again = await r.finish(stored(u), sums);
          assert(again.path === first.path && again.sizeBytes === first.sizeBytes, "asked twice, finish named another file");
          assert((await r.held(stored(u)))?.bytes === start.body.byteLength, "a finished upload is not known to be finished");
          assert(same(await bytesOf(await a.get(first.path), "get"), start.body), "get returned other bytes");
        } finally {
          await r.cancel(u);
        }
        const { entries } = await listAll(`${dir}/`);
        assert(entries.length === 0, `cancelling left ${entries.map((e) => e.name).join(", ")}`);
        assert(!(await r.held(stored(u)))?.bytes, "a dropped upload still holds bytes");
      }),
      check("an upload dropped half way leaves nothing, asked twice", async (dir) => {
        const { u, body } = await opened(`${dir}/dropped.bin`, 2, 22);
        const next = await r.append(u, 0, part(u, body, 1));
        await r.cancel(stored(next));
        await r.cancel(stored(next));
        const { entries } = await listAll(`${dir}/`);
        assert(entries.length === 0, `the listing shows ${entries.map((e) => e.name).join(", ")}`);
      }),
    );
    if (r.links) {
      const links = r.links;
      checks.push(
        check("a client sends the bytes itself, without a credential", async (dir) => {
          const { u, body } = await opened(`${dir}/direct.bin`, 3, 23);
          try {
            const all = Array.from({ length: partCount(u) }, (_, i) => i + 1);
            const to = await links(stored(u), all);
            const send = (url: string, bytes: Uint8Array, headers: Record<string, string> = {}) => fetchFn(url, { method: "PUT", headers, body: new Uint8Array(bytes), redirect: "manual" });
            if (to.kind === "parts") {
              // In any order, and not all of them.
              for (const n of [3, 1]) {
                const res = await send(to.parts.find((p) => p.n === n)!.url, part(u, body, n));
                assert(res.ok, `part ${n} was answered ${res.status}`);
              }
              const held = await r.held(stored(u));
              assert(held?.bytes === u.partBytes && held.parts?.join() === "1,3", `it says it holds ${held?.bytes} bytes and parts ${held?.parts?.join()}`);
              const short = await send(to.parts[1]!.url, part(u, body, 2).subarray(1));
              assert(!short.ok, "a part of another size than was agreed was taken");
              const res = await send(to.parts[1]!.url, part(u, body, 2));
              assert(res.ok, `part 2 was answered ${res.status}`);
            } else {
              for (let at = 0; at < body.byteLength; at += to.sendBytes) {
                const end = Math.min(at + to.sendBytes, body.byteLength);
                const res = await send(to.url, body.subarray(at, end), { "content-range": `bytes ${at}-${end - 1}/${body.byteLength}` });
                assert(res.ok || res.status === 308, `bytes from ${at} were answered ${res.status}`);
                await res.body?.cancel();
              }
            }
            const o = await r.finish(stored(u));
            assert(same(await bytesOf(await a.get(o.path), "get"), body), "get returned other bytes");
          } finally {
            await r.cancel(u);
          }
        }),
      );
    }
  }

  if (a.presign) {
    const fetchFn = opts.fetchFn ?? defaultFetch;
    checks.push(
      check("presigned URLs read and write without a credential", async (dir, put) => {
        const body = sampleBytes(2_000, 11);
        const s = await put(`${dir}/signed (1).bin`, body);
        const got = await fetchFn(await a.presign!(s.path, { method: "GET", expiresIn: 60 }));
        assert(got.ok, `the read URL answered ${got.status}`);
        assert(same(new Uint8Array(await got.arrayBuffer()), body), "the read URL returned other bytes");
        const next = sampleBytes(1_500, 12);
        const wrote = await fetchFn(await a.presign!(s.path, { method: "PUT", expiresIn: 60 }), { method: "PUT", body: new Uint8Array(next) });
        assert(wrote.ok, `the write URL answered ${wrote.status}`);
        assert(same(await bytesOf(await a.get(s.path), "get"), next), "the write URL did not change the file");
        const tampered = (await a.presign!(s.path, { method: "GET", expiresIn: 60 })).replace(/.$/, (c) => (c === "0" ? "1" : "0"));
        const refused = await fetchFn(tampered);
        assert(refused.status === 403, `a tampered URL answered ${refused.status}`);
      }),
    );
  }

  if (opts.denied) {
    const denied = opts.denied;
    checks.push(
      check("a refused credential is an auth or scope error", async () => {
        const err = await denied.list({ limit: 1 }).then(() => null, (e: unknown) => e);
        assert(err instanceof AdapterError, `expected an AdapterError, got ${String(err)}`);
        assert(err.code === "auth" || err.code === "scope", `the error's code is ${err.code}`);
      }),
    );
  }
  return checks;
}

/** Runs every check in turn and reports; never throws. */
export async function runConformance(a: StorageAdapter, opts: ConformanceOptions = {}): Promise<ConformanceReport> {
  const report: ConformanceReport = { provider: a.provider, passed: 0, failed: 0, checks: [] };
  for (const c of conformanceChecks(a, opts)) {
    const started = Date.now();
    try {
      await c.run();
      report.passed++;
      report.checks.push({ name: c.name, ok: true, ms: Date.now() - started });
    } catch (err) {
      report.failed++;
      report.checks.push({ name: c.name, ok: false, ms: Date.now() - started, detail: err instanceof Error ? err.message : String(err) });
    }
  }
  return report;
}
