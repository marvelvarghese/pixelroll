import { createHash, createHmac } from "node:crypto";
import type { FetchFn } from "@saas/storage-adapters";

// An in-memory Azure Blob container, from learn.microsoft.com's REST pages: it
// checks the Shared Key signature or the SAS token, the MD5 of what arrives, and
// names its errors in x-ms-error-code. The real check is Azurite, in the storage
// conformance workflow.

export interface FakeAzure {
  blobs: Map<string, { body: Uint8Array; md5: string | null }>;
  /** Blocks sent and not made part of a blob. */
  blocks: Map<string, Map<string, Uint8Array>>;
  fetchFn: FetchFn;
}

const md5 = (b: Uint8Array) => createHash("md5").update(b).digest("base64");
const fail = (status: number, code: string, bare = false) => new Response(bare ? null : `<?xml version="1.0"?><Error><Code>${code}</Code></Error>`, { status, headers: { "x-ms-error-code": code } });
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function fakeAzure(opts: { account: string; container: string; key: string; sig?: string }): FakeAzure {
  const blobs: FakeAzure["blobs"] = new Map();
  const blocks: FakeAzure["blocks"] = new Map();

  const fetchFn: FetchFn = async (input, init) => {
    const u = new URL(input);
    const method = init?.method ?? "GET";
    const h = new Headers(init?.headers);
    const body = init?.body ? new Uint8Array(init.body as Uint8Array) : new Uint8Array();
    const bare = method === "HEAD";
    if (u.searchParams.has("sig")) {
      if (!opts.sig || u.searchParams.get("sig") !== opts.sig || h.has("authorization")) return fail(403, "AuthenticationFailed", bare);
    } else {
      const own = [...h].filter(([k]) => k.startsWith("x-ms-")).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}:${v}\n`).join("");
      const params = [...u.searchParams].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `\n${k}:${v}`).join("");
      const parts = [method, "", "", body.byteLength || "", h.get("content-md5") ?? "", h.get("content-type") ?? "", "", "", h.get("if-match") ?? "", h.get("if-none-match") ?? "", "", h.get("range") ?? ""];
      const want = createHmac("sha256", Buffer.from(opts.key, "base64")).update(`${parts.join("\n")}\n${own}/${opts.account}${u.pathname}${params}`, "utf8").digest("base64");
      if (h.get("authorization") !== `SharedKey ${opts.account}:${want}`) return fail(403, "AuthenticationFailed", bare);
    }
    const [, container, ...rest] = u.pathname.split("/");
    if (container !== opts.container) return fail(404, "ContainerNotFound", bare);
    const name = rest.map(decodeURIComponent).join("/");
    if (h.has("content-md5") && h.get("content-md5") !== md5(body)) return fail(400, "Md5Mismatch");

    if (!name) {
      const prefix = u.searchParams.get("prefix") ?? "";
      const size = Number(u.searchParams.get("maxresults") ?? 5000);
      const all = [...blobs].filter(([k]) => k.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : 1));
      const from = Number(u.searchParams.get("marker") ?? 0);
      const xml = all.slice(from, from + size).map(([k, b]) => `<Blob><Name>${esc(k)}</Name><Properties><Last-Modified>Tue, 22 Dec 2026 10:00:00 GMT</Last-Modified><Content-Length>${b.body.byteLength}</Content-Length>${b.md5 ? `<Content-MD5>${b.md5}</Content-MD5>` : "<Content-MD5 />"}</Properties></Blob>`).join("");
      return new Response(`<?xml version="1.0"?><EnumerationResults><Blobs>${xml}</Blobs>${from + size < all.length ? `<NextMarker>${from + size}</NextMarker>` : "<NextMarker />"}</EnumerationResults>`);
    }
    const comp = u.searchParams.get("comp");
    if (method === "PUT" && comp === "block") {
      if (!blocks.has(name)) blocks.set(name, new Map());
      blocks.get(name)!.set(u.searchParams.get("blockid")!, body);
      return new Response(null, { status: 201 });
    }
    if (method === "GET" && comp === "blocklist") {
      const mine = blocks.get(name);
      if (!mine && !blobs.has(name)) return fail(404, "BlobNotFound");
      const list = [...(mine ?? [])].sort(([a], [b]) => (a < b ? -1 : 1)).map(([id, b]) => `<Block><Name>${id}</Name><Size>${b.byteLength}</Size></Block>`).join("");
      return new Response(`<?xml version="1.0"?><BlockList><UncommittedBlocks>${list}</UncommittedBlocks></BlockList>`);
    }
    if (method === "PUT" && comp === "blocklist") {
      if (blobs.has(name) && h.get("if-none-match") === "*") return fail(412, "ConditionNotMet");
      const ids = [...new TextDecoder().decode(body).matchAll(/<Latest>(.*?)<\/Latest>/g)].map((m) => m[1]!);
      const mine = blocks.get(name);
      if (ids.some((i) => !mine?.has(i))) return fail(400, "InvalidBlockList");
      // The MD5 is kept as it is told: the blocks were checked.
      blobs.set(name, { body: new Uint8Array(Buffer.concat(ids.map((i) => mine!.get(i)!))), md5: h.get("x-ms-blob-content-md5") });
      blocks.delete(name);
      return new Response(null, { status: 201 });
    }
    const source = h.get("x-ms-copy-source");
    if (method === "PUT" && source) {
      const s = new URL(source);
      if (opts.sig && u.searchParams.has("sig") && s.searchParams.get("sig") !== opts.sig) return fail(403, "CannotVerifyCopySource");
      const from = blobs.get(s.pathname.split("/").slice(2).map(decodeURIComponent).join("/"));
      if (!from) return fail(404, "BlobNotFound");
      blobs.set(name, { ...from });
      return new Response(null, { status: 202, headers: { "x-ms-copy-status": "success" } });
    }
    if (method === "PUT") {
      if (h.get("x-ms-blob-type") !== "BlockBlob") return fail(400, "MissingRequiredHeader");
      if (blobs.has(name) && h.get("if-none-match") === "*") return fail(409, "BlobAlreadyExists");
      blobs.set(name, { body, md5: md5(body) });
      return new Response(null, { status: 201, headers: { "content-md5": md5(body) } });
    }
    const b = blobs.get(name);
    if (!b) return fail(404, "BlobNotFound", bare);
    if (method === "DELETE") return blobs.delete(name), new Response(null, { status: 202 });
    const headers = { "content-length": String(b.body.byteLength), "last-modified": "Tue, 22 Dec 2026 10:00:00 GMT", ...(b.md5 ? { "content-md5": b.md5 } : {}) };
    if (bare) return new Response(null, { headers });
    const r = /^bytes=(\d+)-(\d*)$/.exec(h.get("range") ?? "");
    return r ? new Response(new Uint8Array(b.body.subarray(Number(r[1]), r[2] ? Number(r[2]) + 1 : undefined)), { status: 206 }) : new Response(new Uint8Array(b.body));
  };
  return { blobs, blocks, fetchFn };
}
