import { createHash } from "node:crypto";
import type { FetchFn } from "@saas/storage-adapters";

// An in-memory WebDAV server for what a real one makes hard to provoke: odd
// but legal answers, failures part-way, servers without quota or ranges. The
// suite also runs on a real server (WsgiDAV) in the conformance workflow.

export interface DavOptions {
  user: string;
  pass: string;
  base?: string;
  /** Nextcloud answers with the hash it computed. */
  hashes?: boolean;
  ignoreRange?: boolean;
  noQuota?: boolean;
  noPutEtag?: boolean;
  /** No ETag anywhere, so nothing but its size says which file it is. */
  noEtag?: boolean;
  /** Absolute hrefs, `D:` prefix, weak ETags. */
  odd?: boolean;
  /** Uploads in chunks next to the person's files, as Nextcloud's developer manual has them; `refuse`: a server that has the address and not the feature. */
  chunks?: "take" | "refuse";
  /** Refuse a streamed upload with this status before reading it. */
  refuseStream?: number;
  /** Takes no notice of If-None-Match and Overwrite. */
  deaf?: boolean;
}

export function fakeWebDav(o: DavOptions) {
  const base = o.base ?? "/dav";
  const files = new Map<string, { body: Uint8Array; rev: number }>();
  const folders = new Set<string>([""]);
  const requests: string[] = [];
  /** Chunks by upload and name. */
  const uploads = new Map<string, Map<string, Uint8Array>>();
  const uploadsBase = base.replace("/files/", "/uploads/");
  const chunked = async (method: string, path: string, h: Headers, init: RequestInit | undefined): Promise<Response> => {
    if (o.chunks === "refuse") return new Response(null, { status: 405 });
    const [id, name] = path.split("/") as [string, string | undefined];
    const u = uploads.get(id);
    const to = h.get("destination");
    if (method === "MKCOL") return u ? new Response(null, { status: 405 }) : to ? (uploads.set(id, new Map()), new Response(null, { status: 201 })) : new Response(null, { status: 400 });
    if (!u) return new Response(null, { status: 404 });
    if (method === "DELETE") return uploads.delete(id), new Response(null, { status: 204 });
    if (method === "PROPFIND") {
      const at = `${uploadsBase}/${id}`;
      const file = (n: string, size: number) => `<d:response><d:href>${at}/${n}</d:href><d:propstat><d:prop><d:resourcetype/><d:getcontentlength>${size}</d:getcontentlength></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
      return new Response(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"><d:response><d:href>${at}/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>${file(".file", 0)}${[...u].map(([n, b]) => file(n, b.byteLength)).join("")}</d:multistatus>`, { status: 207 });
    }
    if (!to) return new Response(null, { status: 400 });
    if (method === "PUT") {
      const n = Number(name);
      if (!(n >= 1 && n <= 10_000)) return new Response(null, { status: 400 });
      u.set(name!, new Uint8Array(init!.body as Uint8Array));
      return new Response(null, { status: 201 });
    }
    if (method !== "MOVE" || name !== ".file") return new Response(null, { status: 405 });
    const names = [...u.keys()].sort();
    if (names.slice(0, -1).some((n) => u.get(n)!.byteLength < 5_000_000)) return new Response(null, { status: 400 });
    const body = new Uint8Array(Buffer.concat(names.map((n) => u.get(n)!)));
    if (Number(h.get("oc-total-length")) !== body.byteLength) return new Response(null, { status: 400 });
    const target = decodeURIComponent(new URL(to).pathname.slice(base.length + 1));
    if (!folders.has(parent(target))) return new Response(null, { status: 409 });
    if (files.has(target) && !o.deaf && h.get("overwrite") === "F") return new Response(null, { status: 412 });
    files.set(target, { body, rev: ++rev });
    uploads.delete(id);
    return new Response(null, { status: 201 });
  };
  let rev = 0;
  const p = o.odd ? "D" : "d";
  const etag = (path: string) => `${o.odd ? "W/" : ""}"r${files.get(path)!.rev}"`;
  const enc = (path: string) => path.split("/").map(encodeURIComponent).join("/");
  const parent = (path: string) => path.split("/").slice(0, -1).join("/");
  const entry = (path: string): string => {
    const f = files.get(path);
    const href = `${o.odd ? "https://dav.test" : ""}${base}/${enc(path)}${f || !path ? "" : "/"}`;
    const props = f ? `<${p}:resourcetype/><${p}:getcontentlength>${f.body.byteLength}</${p}:getcontentlength>${o.noEtag ? "" : `<${p}:getetag>${etag(path).replace(/"/g, "&quot;")}</${p}:getetag>`}` : `<${p}:resourcetype><${p}:collection/></${p}:resourcetype>`;
    return `<${p}:response><${p}:href>${href}</${p}:href><${p}:propstat><${p}:prop>${props}</${p}:prop><${p}:status>HTTP/1.1 200 OK</${p}:status></${p}:propstat>${f ? "" : `<${p}:propstat><${p}:prop><${p}:getcontentlength/><${p}:getetag/></${p}:prop><${p}:status>HTTP/1.1 404 Not Found</${p}:status></${p}:propstat>`}</${p}:response>`;
  };
  const multi = (body: string) => new Response(`<?xml version="1.0"?>\n<${p}:multistatus xmlns:${p}="DAV:">${body}</${p}:multistatus>`, { status: 207 });

  const fetchFn: FetchFn = async (input, init) => {
    const u = new URL(input);
    const method = init?.method ?? "GET";
    const h = new Headers(init?.headers);
    requests.push(`${method} ${decodeURIComponent(u.pathname)}`);
    if (h.get("authorization") !== `Basic ${btoa(`${o.user}:${o.pass}`)}`) return new Response(null, { status: 401 });
    if (o.chunks && u.pathname.startsWith(`${uploadsBase}/`)) return chunked(method, decodeURIComponent(u.pathname.slice(uploadsBase.length + 1)), h, init);
    if (!`${u.pathname}/`.startsWith(`${base}/`)) return new Response(null, { status: 302, headers: { location: "https://dav.test/login" } });
    const path = decodeURIComponent(u.pathname.slice(base.length)).replace(/^\/+|\/+$/g, "");
    const f = files.get(path);
    switch (method) {
      case "MKCOL":
        if (folders.has(path) || f) return new Response(null, { status: 405 });
        if (!folders.has(parent(path))) return new Response(null, { status: 409 });
        folders.add(path);
        return new Response(null, { status: 201 });
      case "PUT": {
        if (init!.body instanceof ReadableStream && o.refuseStream) return new Response(null, { status: o.refuseStream });
        const body = new Uint8Array(await new Response(init!.body as BodyInit).arrayBuffer());
        if (!folders.has(parent(path))) return new Response(null, { status: 409 });
        if (f && !o.deaf && h.get("if-none-match") === "*") return new Response(null, { status: 412 });
        files.set(path, { body, rev: ++rev });
        const headers: Record<string, string> = o.noPutEtag || o.noEtag ? {} : { etag: etag(path) };
        if (o.hashes && h.get("x-hash") === "sha256") headers["x-hash-sha256"] = createHash("sha256").update(body).digest("hex");
        return new Response(null, { status: f ? 204 : 201, headers });
      }
      case "MOVE": {
        const to = decodeURIComponent(new URL(h.get("destination")!).pathname.slice(base.length + 1));
        if (!f) return new Response(null, { status: 404 });
        if (!folders.has(parent(to))) return new Response(null, { status: 409 });
        if (files.has(to) && !o.deaf && h.get("overwrite") === "F") return new Response(null, { status: 412 });
        files.set(to, f);
        files.delete(path);
        return new Response(null, { status: 201 });
      }
      case "DELETE":
        if (!f && !folders.has(path)) return new Response(null, { status: 404 });
        files.delete(path);
        for (const x of [...files.keys()]) if (x.startsWith(`${path}/`)) files.delete(x);
        for (const x of [...folders]) if (x && (x === path || x.startsWith(`${path}/`))) folders.delete(x);
        return new Response(null, { status: 204 });
      case "PROPFIND": {
        if (String(init!.body).includes("quota")) {
          return multi(`<${p}:response><${p}:href>${base}</${p}:href><${p}:propstat><${p}:prop>${o.noQuota ? "" : `<${p}:quota-used-bytes>100</${p}:quota-used-bytes><${p}:quota-available-bytes>${o.odd ? -3 : 900}</${p}:quota-available-bytes>`}</${p}:prop><${p}:status>HTTP/1.1 200 OK</${p}:status></${p}:propstat></${p}:response>`);
        }
        if (!f && !folders.has(path)) return new Response(null, { status: 404 });
        const kids = h.get("depth") === "1" ? [...folders, ...files.keys()].filter((x) => x && parent(x) === path) : [];
        // The folder itself need not come first.
        return multi([...(o.odd ? [...kids, path] : [path, ...kids])].map(entry).join(""));
      }
      case "GET": {
        if (!f) return new Response(null, { status: 404 });
        const r = o.ignoreRange ? null : /^bytes=(\d+)-(\d*)$/.exec(h.get("range") ?? "");
        return r ? new Response(f.body.slice(Number(r[1]), r[2] ? Number(r[2]) + 1 : undefined), { status: 206 }) : new Response(f.body);
      }
    }
    return new Response(null, { status: 405 });
  };
  return { files, folders, requests, uploads, fetchFn };
}
