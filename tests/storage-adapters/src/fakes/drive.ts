import { createHash } from "node:crypto";
import type { FetchFn } from "@saas/storage-adapters";

// An in-memory Google Drive v3: files by id, md5Checksum, appProperties (124
// bytes each, as Drive enforces), list with pageToken, about.storageQuota.
// https://developers.google.com/workspace/drive/api/reference/rest/v3/files

const md5 = (b: Uint8Array) => createHash("md5").update(b).digest("hex");

export interface FakeDriveFile {
  id: string;
  name: string;
  parents: string[];
  mimeType: string;
  body: Uint8Array;
  trashed: boolean;
  appProperties: Record<string, string>;
  modifiedTime: string;
}

export function driveError(status: number, reason: string, headers: Record<string, string> = {}): Response {
  return Response.json({ error: { code: status, message: reason, errors: [{ domain: "global", reason, message: reason }] } }, { status, headers });
}

export interface FakeDrive {
  files: Map<string, FakeDriveFile>;
  fetchFn: FetchFn;
}

export function fakeDrive(opts: { token: string; limit?: number }): FakeDrive {
  const files: FakeDrive["files"] = new Map();
  let n = 0;
  const newId = () => `drv${String(++n).padStart(12, "0")}`;
  const usage = () => [...files.values()].reduce((t, f) => t + f.body.byteLength, 0);

  const pick = (f: FakeDriveFile, fields: string | null): Record<string, unknown> => {
    // Without `fields`, Drive returns kind, id, name and mimeType only.
    const all: Record<string, unknown> = { id: f.id, name: f.name, mimeType: f.mimeType, parents: f.parents, trashed: f.trashed, modifiedTime: f.modifiedTime };
    if (!f.mimeType.startsWith("application/vnd.google-apps.")) Object.assign(all, { md5Checksum: md5(f.body), size: String(f.body.byteLength) });
    if (Object.keys(f.appProperties).length) all.appProperties = f.appProperties;
    const want = (fields ?? "id,name,mimeType").split(",");
    return Object.fromEntries(Object.entries(all).filter(([k]) => want.includes(k)));
  };

  const fetchFn: FetchFn = async (input, init) => {
    const u = new URL(input);
    const method = init?.method ?? "GET";
    const h = new Headers(init?.headers);
    if (h.get("authorization") !== `Bearer ${opts.token}`) return driveError(401, "authError");
    const fields = u.searchParams.get("fields");

    if (u.pathname === "/upload/drive/v3/files" && method === "POST" && u.searchParams.get("uploadType") === "multipart") {
      const boundary = /boundary=(\S+)/.exec(h.get("content-type") ?? "")![1]!;
      const raw = Buffer.from(init!.body as Uint8Array);
      const start = raw.indexOf("\r\n\r\n") + 4;
      const meta = JSON.parse(raw.subarray(start, raw.indexOf(`\r\n--${boundary}`, start)).toString("utf8")) as Partial<FakeDriveFile>;
      const second = raw.indexOf("\r\n\r\n", raw.indexOf(`--${boundary}`, start)) + 4;
      const body = new Uint8Array(raw.subarray(second, raw.lastIndexOf(`\r\n--${boundary}--`)));
      for (const [k, v] of Object.entries(meta.appProperties ?? {})) if (Buffer.byteLength(k + v) > 124) return driveError(400, "propertyTooLong");
      if (opts.limit !== undefined && usage() + body.byteLength > opts.limit) return driveError(403, "storageQuotaExceeded");
      const f: FakeDriveFile = { id: newId(), name: meta.name ?? "Untitled", parents: meta.parents ?? ["root"], mimeType: "application/octet-stream", body, trashed: false, appProperties: meta.appProperties ?? {}, modifiedTime: new Date().toISOString() };
      files.set(f.id, f);
      return Response.json(pick(f, fields));
    }
    const up = /^\/upload\/drive\/v3\/files\/([^/]+)$/.exec(u.pathname);
    if (up && method === "PATCH") {
      const f = files.get(up[1]!);
      if (!f) return driveError(404, "notFound");
      f.body = new Uint8Array(init!.body as Uint8Array);
      f.modifiedTime = new Date().toISOString();
      return Response.json(pick(f, fields));
    }
    if (u.pathname === "/drive/v3/about") {
      return Response.json({ storageQuota: { ...(opts.limit === undefined ? {} : { limit: String(opts.limit) }), usage: String(usage()) } });
    }
    if (u.pathname === "/drive/v3/files" && method === "GET") {
      const parent = /'([^']+)' in parents/.exec(u.searchParams.get("q") ?? "")?.[1];
      const all = [...files.values()].filter((f) => !f.trashed && (!parent || f.parents.includes(parent)) && f.mimeType !== "application/vnd.google-apps.folder");
      const from = Number(u.searchParams.get("pageToken") ?? 0);
      const size = Number(u.searchParams.get("pageSize") ?? 100);
      const inner = /files\((.*)\)/.exec(fields ?? "")?.[1] ?? null;
      return Response.json({ files: all.slice(from, from + size).map((f) => pick(f, inner)), ...(from + size < all.length ? { nextPageToken: String(from + size) } : {}) });
    }
    const m = /^\/drive\/v3\/files\/([^/]+)$/.exec(u.pathname);
    const f = m ? files.get(m[1]!) : undefined;
    if (!f) return driveError(404, "notFound");
    if (method === "DELETE") return files.delete(f.id), new Response(null, { status: 204 });
    if (u.searchParams.get("alt") !== "media") return Response.json(pick(f, fields));
    const r = /^bytes=(\d+)-(\d*)$/.exec(h.get("range") ?? "");
    return r ? new Response(f.body.slice(Number(r[1]), r[2] ? Number(r[2]) + 1 : undefined), { status: 206 }) : new Response(f.body);
  };
  return { files, fetchFn };
}
