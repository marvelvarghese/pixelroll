import { hashOf, type FetchFn } from "@saas/storage-adapters";

// An in-memory Dropbox API v2, from github.com/dropbox/dropbox-api-spec: paths
// ignore case, endpoint errors are 409 with an error_summary, arguments of
// content calls come in an ASCII header, cursors page through one ordered log.

export interface FakeDropbox {
  files: Map<string, { display: string; body: Uint8Array; at: string }>;
  fetchFn: FetchFn;
  /** Forgets every cursor, as Dropbox may. */
  resetCursors(): void;
  /** Deletes a folder and everything in it, as a person would. */
  removeFolder(path: string): void;
}

const fail = (summary: string, status = 409) => Response.json({ error_summary: `${summary}/..`, error: {} }, { status });

export function fakeDropbox(opts: { token: string; limit?: number; team?: boolean }): FakeDropbox {
  const files: FakeDropbox["files"] = new Map();
  const folders = new Set<string>([""]);
  const sessions = new Map<string, Uint8Array>();
  const log: { path: string; display: string; deleted: boolean }[] = [];
  let epoch = 1;
  let n = 0;
  const used = () => [...files.values()].reduce((t, f) => t + f.body.byteLength, 0);
  const touch = (path: string, display: string, deleted: boolean) => void log.push({ path, display, deleted });
  const meta = (path: string) => {
    const f = files.get(path)!;
    return { ".tag": "file", id: `id:${path.length}`, name: f.display.split("/").pop(), path_lower: path, path_display: f.display, size: f.body.byteLength, content_hash: hashOf("content_hash", f.body), server_modified: f.at };
  };
  const save = (commit: { path: string; mode: string }, body: Uint8Array): Response => {
    const path = commit.path.toLowerCase();
    if (folders.has(path)) return fail("path/conflict/folder");
    if (files.has(path) && commit.mode !== "overwrite") return fail("path/conflict/file");
    if (opts.limit !== undefined && used() + body.byteLength > opts.limit) return fail("path/insufficient_space");
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) folders.add(parts.slice(0, i).join("/"));
    files.set(path, { display: commit.path, body, at: "2026-12-22T10:00:00Z" });
    touch(path, commit.path, false);
    const rest: Record<string, unknown> = meta(path);
    delete rest[".tag"]; // upload answers a FileMetadata, untagged
    return Response.json(rest);
  };
  const cursorOf = (c: object) => btoa(encodeURIComponent(JSON.stringify({ epoch, ...c })));

  /** A cursor is either inside a first listing (`at`) or after it, in the log (`seq`). */
  const step = (c: { path: string; limit: number; at?: string; seq: number }): Response => {
    const under = (p: string) => p.startsWith(`${c.path}/`);
    if (c.at !== undefined) {
      const all = [...folders, ...files.keys()].filter((p) => p && under(p) && p > c.at!).sort();
      const page = all.slice(0, c.limit);
      const more = all.length > page.length;
      const next = more ? { ...c, at: page[page.length - 1]! } : { path: c.path, limit: c.limit, seq: c.seq };
      return Response.json({ entries: page.map((p) => (files.has(p) ? meta(p) : { ".tag": "folder", name: p.split("/").pop(), path_lower: p, path_display: p })), cursor: cursorOf(next), has_more: more });
    }
    const all = log.map((e, i) => ({ ...e, i })).filter((e) => e.i >= c.seq && under(e.path));
    const page = all.slice(0, c.limit);
    const more = all.length > page.length;
    return Response.json({
      entries: page.map((e) => (e.deleted || !files.has(e.path) ? { ".tag": "deleted", name: e.path.split("/").pop(), path_lower: e.path, path_display: e.display } : meta(e.path))),
      cursor: cursorOf({ path: c.path, limit: c.limit, seq: more ? page[page.length - 1]!.i + 1 : log.length }),
      has_more: more,
    });
  };

  const fetchFn: FetchFn = async (input, init) => {
    const u = new URL(input);
    const h = new Headers(init?.headers);
    if (h.get("authorization") !== `Bearer ${opts.token}`) return fail("invalid_access_token", 401);
    if (init?.method !== "POST") return new Response("Unexpected method", { status: 400 });
    const route = u.pathname.replace("/2/", "");
    const content = u.host === "content.dropboxapi.com";
    const raw = content ? h.get("dropbox-api-arg")! : String(init.body);
    if (content && /[^\x20-\x7e]/.test(raw)) return new Response("bad header", { status: 400 });
    const arg = JSON.parse(raw) as Record<string, never> & { path: string; cursor: never; content_hash?: string; commit: never; limit?: number; recursive?: boolean };
    const body = content ? new Uint8Array((init.body as Uint8Array | undefined) ?? new Uint8Array()) : new Uint8Array();
    if (arg?.content_hash && arg.content_hash !== hashOf("content_hash", body)) return fail("content_hash_mismatch");
    switch (route) {
      case "files/upload":
        if (body.byteLength > 150 * 1024 * 1024) return fail("payload_too_large");
        return save(arg as never, body);
      case "files/upload_session/start": {
        const id = `s${++n}`;
        sessions.set(id, body);
        return Response.json({ session_id: id });
      }
      case "files/upload_session/append_v2":
      case "files/upload_session/finish": {
        const { session_id, offset } = arg.cursor as { session_id: string; offset: number };
        const have = sessions.get(session_id);
        if (!have) return fail("lookup_failed/not_found");
        if (have.byteLength !== offset) return Response.json({ error_summary: "lookup_failed/incorrect_offset/..", error: { ".tag": "lookup_failed", lookup_failed: { ".tag": "incorrect_offset", correct_offset: have.byteLength } } }, { status: 409 });
        const all = new Uint8Array(Buffer.concat([have, body]));
        if (route.endsWith("append_v2")) return sessions.set(session_id, all), new Response("null");
        sessions.delete(session_id);
        return save(arg.commit, all);
      }
      case "files/download": {
        const f = files.get(arg.path.toLowerCase());
        if (!f) return fail("path/not_found");
        const r = /^bytes=(\d+)-(\d*)$/.exec(h.get("range") ?? "");
        return r ? new Response(f.body.slice(Number(r[1]), r[2] ? Number(r[2]) + 1 : undefined), { status: 206 }) : new Response(f.body);
      }
      case "files/get_metadata": {
        const p = arg.path.toLowerCase();
        if (files.has(p)) return Response.json(meta(p));
        return folders.has(p) ? Response.json({ ".tag": "folder", name: p }) : fail("path/not_found");
      }
      case "files/delete_v2": {
        const p = arg.path.toLowerCase();
        if (!files.has(p)) return fail("path_lookup/not_found");
        const m = meta(p);
        touch(p, files.get(p)!.display, true);
        files.delete(p);
        return Response.json({ metadata: m });
      }
      case "files/move_v2": {
        const { from_path, to_path } = arg as unknown as { from_path: string; to_path: string };
        const [from, to] = [from_path.toLowerCase(), to_path.toLowerCase()];
        const f = files.get(from);
        if (!f) return fail("from_lookup/not_found");
        if (files.has(to)) return fail("to/conflict/file");
        touch(from, f.display, true);
        files.delete(from);
        for (let at = to.indexOf("/", 1); at > 0; at = to.indexOf("/", at + 1)) folders.add(to.slice(0, at));
        files.set(to, { ...f, display: to_path });
        touch(to, to_path, false);
        return Response.json({ metadata: meta(to) });
      }
      case "files/create_folder_v2":
        folders.add(arg.path.toLowerCase());
        return Response.json({ metadata: { name: arg.path } });
      case "files/list_folder": {
        const p = arg.path.toLowerCase();
        if (p === "/") return new Response('Specify the root folder as an empty string rather than as "/".', { status: 400 });
        if (!folders.has(p)) return fail("path/not_found");
        if (!arg.recursive) throw new Error("the adapter lists recursively");
        return step({ path: p, limit: arg.limit ?? 2000, at: "", seq: log.length });
      }
      case "files/list_folder/get_latest_cursor": {
        const p = arg.path.toLowerCase();
        return folders.has(p) ? Response.json({ cursor: cursorOf({ path: p, limit: 2000, seq: log.length }) }) : fail("path/not_found");
      }
      case "files/list_folder/continue": {
        const c = JSON.parse(decodeURIComponent(atob(arg.cursor as string))) as { epoch: number; path: string; limit: number; at?: string; seq: number };
        return c.epoch === epoch ? step(c) : fail("reset");
      }
      case "users/get_space_usage":
        return Response.json({
          used: used(),
          allocation: opts.team ? { ".tag": "team", used: 5_000, allocated: opts.limit ?? 9_000, user_within_team_space_allocated: 0 } : { ".tag": "individual", allocated: opts.limit ?? 2_000_000_000 },
        });
    }
    return new Response(`Unknown route ${route}`, { status: 404 });
  };
  return {
    files,
    fetchFn,
    resetCursors: () => void epoch++,
    removeFolder(path) {
      const p = path.toLowerCase();
      for (const f of [...files.keys()]) if (f.startsWith(`${p}/`)) files.delete(f);
      for (const f of [...folders]) if (f === p || f.startsWith(`${p}/`)) folders.delete(f);
      // One entry for the folder; Dropbox leaves its contents to be implied.
      for (const e of log) if (e.path.startsWith(`${p}/`)) e.path = "";
      touch(p, path, true);
    },
  };
}
