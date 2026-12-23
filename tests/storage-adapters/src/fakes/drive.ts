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
  /** Open resumable sessions. */
  sessions: Map<string, { chunks: Uint8Array[]; received: number }>;
  /** Puts a file or folder there as a person would, outside the app. */
  add(f: Partial<FakeDriveFile> & { name: string }): FakeDriveFile;
  /** Makes the next chunk of a resumable upload be taken only this far. */
  takeOnly: number | null;
  fetchFn: FetchFn;
}

export function fakeDrive(opts: { token: string; limit?: number; scope?: "app" | "full" }): FakeDrive {
  const files: FakeDrive["files"] = new Map();
  let n = 0;
  const newId = () => `drv${String(++n).padStart(12, "0")}`;
  const sessions: FakeDrive["sessions"] = new Map();
  const targets = new Map<string, { file: FakeDriveFile; create: boolean; size: number; fields: string | null }>();
  const own = new Set<string>();
  // The change list keeps one entry per file: its latest.
  const log = new Map<string, number>();
  let seq = 1;
  const touch = (id: string) => {
    log.delete(id);
    log.set(id, seq++);
  };
  /** drive.file hides what the app did not create. */
  const visible = (f: FakeDriveFile | undefined): f is FakeDriveFile => Boolean(f && (opts.scope === "full" || own.has(f.id)));
  const usage = () => [...files.values()].reduce((t, f) => t + f.body.byteLength, 0);

  const blank = (f: Partial<FakeDriveFile> & { name: string }): FakeDriveFile => ({
    id: newId(), parents: ["root"], mimeType: "application/octet-stream", body: new Uint8Array(), trashed: false, appProperties: {}, modifiedTime: new Date().toISOString(), ...f,
  });

  const pick = (f: FakeDriveFile, fields: string | null): Record<string, unknown> => {
    // Without `fields`, Drive returns kind, id, name and mimeType only.
    const all: Record<string, unknown> = { id: f.id, name: f.name, mimeType: f.mimeType, parents: f.parents, trashed: f.trashed, modifiedTime: f.modifiedTime };
    if (!f.mimeType.startsWith("application/vnd.google-apps.")) Object.assign(all, { md5Checksum: md5(f.body), sha1Checksum: createHash("sha1").update(f.body).digest("hex"), size: String(f.body.byteLength) });
    if (Object.keys(f.appProperties).length) all.appProperties = f.appProperties;
    const want = (fields ?? "id,name,mimeType").split(",");
    return Object.fromEntries(Object.entries(all).filter(([k]) => want.includes(k)));
  };

  const fetchFn: FetchFn = async (input, init) => {
    const u = new URL(input);
    const method = init?.method ?? "GET";
    const h = new Headers(init?.headers);
    const upload = u.searchParams.get("upload_id");
    if (upload) {
      // The session URI is the permission; no token is asked for.
      const sess = sessions.get(upload);
      const t = targets.get(upload);
      // Asked again, a session that is done says so.
      if (!sess && t && files.get(t.file.id)?.body.byteLength === t.size && method === "PUT") return Response.json(pick(t.file, t.fields));
      if (!sess || !t) return driveError(404, "notFound");
      if (method === "DELETE") return sessions.delete(upload), new Response(null, { status: 499 });
      const range = h.get("content-range") ?? "";
      const far = () => new Response(null, { status: 308, headers: sess.received ? { range: `bytes=0-${sess.received - 1}` } : {} });
      if (range === `bytes */${t.size}`) return far();
      const r = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range)!;
      const chunk = new Uint8Array(init!.body as Uint8Array);
      const end = Number(r[2]) + 1;
      if (Number(r[1]) !== sess.received || Number(r[3]) !== t.size || end - sess.received !== chunk.byteLength) return driveError(400, "badContentRange");
      if (end !== t.size && chunk.byteLength % (256 * 1024)) return driveError(400, "badChunkSize");
      const taken = state.takeOnly ?? chunk.byteLength;
      state.takeOnly = null;
      sess.chunks.push(chunk.slice(0, taken));
      sess.received += taken;
      if (sess.received < t.size) return new Response(null, { status: 308, headers: sess.received ? { range: `bytes=0-${sess.received - 1}` } : {} });
      t.file.body = new Uint8Array(Buffer.concat(sess.chunks));
      t.file.modifiedTime = new Date().toISOString();
      files.set(t.file.id, t.file);
      own.add(t.file.id);
      touch(t.file.id);
      sessions.delete(upload);
      return Response.json(pick(t.file, t.fields));
    }
    if (h.get("authorization") !== `Bearer ${opts.token}`) return driveError(401, "authError");
    const fields = u.searchParams.get("fields");

    const resumable = /^\/upload\/drive\/v3\/files(?:\/([^/]+))?$/.exec(u.pathname);
    if (resumable && u.searchParams.get("uploadType") === "resumable") {
      const meta = JSON.parse(String(init!.body)) as Partial<FakeDriveFile>;
      const size = Number(h.get("x-upload-content-length"));
      if (opts.limit !== undefined && usage() + size > opts.limit) return driveError(403, "storageQuotaExceeded");
      const old = resumable[1] ? files.get(resumable[1]) : undefined;
      if (resumable[1] && !old) return driveError(404, "notFound");
      const file = old ?? blank({ ...meta, name: meta.name ?? "Untitled" });
      const id = `sess${++n}`;
      sessions.set(id, { chunks: [], received: 0 });
      targets.set(id, { file, create: !old, size, fields });
      return new Response(null, { headers: { location: `https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=${id}` } });
    }
    if (u.pathname === "/drive/v3/changes/startPageToken") return Response.json({ startPageToken: String(seq) });
    if (u.pathname === "/drive/v3/changes") {
      const from = Number(u.searchParams.get("pageToken"));
      const size = Number(u.searchParams.get("pageSize") ?? 100);
      const inner = /file\((.*?)\)\)/.exec(fields ?? "")?.[1] ?? null;
      const all = [...log].map(([fileId, at]) => ({ fileId, seq: at })).filter((c) => c.seq >= from && (!files.has(c.fileId) ? own.has(c.fileId) || opts.scope === "full" : visible(files.get(c.fileId))));
      const page = all.slice(0, size);
      return Response.json({
        changes: page.map((c) => ({ changeType: "file", fileId: c.fileId, removed: !files.has(c.fileId), ...(files.has(c.fileId) ? { file: pick(files.get(c.fileId)!, inner) } : {}) })),
        ...(all.length > size ? { nextPageToken: String(page[page.length - 1]!.seq + 1) } : { newStartPageToken: String(seq) }),
      });
    }
    if (u.pathname === "/upload/drive/v3/files" && method === "POST" && u.searchParams.get("uploadType") === "multipart") {
      const boundary = /boundary=(\S+)/.exec(h.get("content-type") ?? "")![1]!;
      const raw = Buffer.from(init!.body as Uint8Array);
      const start = raw.indexOf("\r\n\r\n") + 4;
      const meta = JSON.parse(raw.subarray(start, raw.indexOf(`\r\n--${boundary}`, start)).toString("utf8")) as Partial<FakeDriveFile>;
      const second = raw.indexOf("\r\n\r\n", raw.indexOf(`--${boundary}`, start)) + 4;
      const body = new Uint8Array(raw.subarray(second, raw.lastIndexOf(`\r\n--${boundary}--`)));
      for (const [k, v] of Object.entries(meta.appProperties ?? {})) if (Buffer.byteLength(k + v) > 124) return driveError(400, "propertyTooLong");
      if (opts.limit !== undefined && usage() + body.byteLength > opts.limit) return driveError(403, "storageQuotaExceeded");
      if (body.byteLength > 5_000_000) return driveError(400, "uploadTooLarge");
      const f = blank({ ...meta, name: meta.name ?? "Untitled", body });
      files.set(f.id, f);
      own.add(f.id);
      touch(f.id);
      return Response.json(pick(f, fields));
    }
    const up = /^\/upload\/drive\/v3\/files\/([^/]+)$/.exec(u.pathname);
    if (up && method === "PATCH") {
      const f = files.get(up[1]!);
      if (!f) return driveError(404, "notFound");
      f.body = new Uint8Array(init!.body as Uint8Array);
      f.modifiedTime = new Date().toISOString();
      touch(f.id);
      return Response.json(pick(f, fields));
    }
    if (u.pathname === "/drive/v3/about") {
      return Response.json({ storageQuota: { ...(opts.limit === undefined ? {} : { limit: String(opts.limit) }), usage: String(usage()) } });
    }
    // Metadata only: a folder, or an empty file.
    if (u.pathname === "/drive/v3/files" && method === "POST") {
      const f = blank(JSON.parse(String(init!.body)) as { name: string });
      files.set(f.id, f);
      own.add(f.id);
      touch(f.id);
      return Response.json(pick(f, fields));
    }
    if (u.pathname === "/drive/v3/files" && method === "GET") {
      const q = u.searchParams.get("q") ?? "";
      const parent = /'([^']+)' in parents/.exec(q)?.[1];
      const mime = /mimeType (!?=) '([^']+)'/.exec(q);
      const props = [...q.matchAll(/appProperties has \{ key='((?:[^'\\]|\\.)*)' and value='((?:[^'\\]|\\.)*)' \}/g)].map((m) => [m[1]!, m[2]!].map((v) => v.replace(/\\(.)/g, "$1")) as [string, string]);
      const all = [...files.values()].filter(
        (f) => visible(f) && !(q.includes("trashed = false") && f.trashed) && (!parent || f.parents.includes(parent)) && props.every(([k, v]) => f.appProperties[k] === v) && (!mime || (f.mimeType === mime[2]) === (mime[1] === "=")),
      );
      const from = Number(u.searchParams.get("pageToken") ?? 0);
      const size = Number(u.searchParams.get("pageSize") ?? 100);
      const inner = /files\((.*)\)/.exec(fields ?? "")?.[1] ?? null;
      return Response.json({ files: all.slice(from, from + size).map((f) => pick(f, inner)), ...(from + size < all.length ? { nextPageToken: String(from + size) } : {}) });
    }
    const m = /^\/drive\/v3\/files\/([^/]+)$/.exec(u.pathname);
    const f = m ? files.get(m[1]!) : undefined;
    if (!visible(f)) return driveError(404, "notFound");
    if (method === "PATCH") {
      const { name, appProperties } = JSON.parse(String(init!.body)) as { name?: string; appProperties?: Record<string, string | null> };
      const next = { ...f.appProperties };
      for (const [k, v] of Object.entries(appProperties ?? {})) {
        if (v === null) delete next[k];
        else if (Buffer.byteLength(k + v) > 124) return driveError(400, "propertyTooLong");
        else next[k] = v;
      }
      const leave = (u.searchParams.get("removeParents") ?? "").split(",");
      const add = u.searchParams.get("addParents");
      if (add && !files.has(add)) return driveError(404, "notFound");
      f.parents = [...f.parents.filter((x) => !leave.includes(x)), ...(add ? [add] : [])];
      // A file is in one folder.
      if (f.parents.length !== 1) return driveError(403, "cannotAddParent");
      Object.assign(f, { name: name ?? f.name, appProperties: next });
      touch(f.id);
      return Response.json(pick(f, fields));
    }
    if (method === "DELETE") return files.delete(f.id), touch(f.id), new Response(null, { status: 204 });
    if (u.searchParams.get("alt") !== "media") return Response.json(pick(f, fields));
    const r = /^bytes=(\d+)-(\d*)$/.exec(h.get("range") ?? "");
    return r ? new Response(f.body.slice(Number(r[1]), r[2] ? Number(r[2]) + 1 : undefined), { status: 206 }) : new Response(f.body);
  };
  const state: FakeDrive = {
    files,
    sessions,
    fetchFn,
    takeOnly: null,
    add(f) {
      const file = blank(f);
      files.set(file.id, file);
      touch(file.id);
      return file;
    },
  };
  return state;
}
