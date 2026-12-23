import { createHash } from "node:crypto";
import type { FetchFn } from "@saas/storage-adapters";

// An in-memory Box, from Box's OpenAPI document: files and folders by numeric
// id, names unique in a folder whatever their case, 409s that name what is in
// the way, content-md5 and Digest checked, downloads by redirect to another host.

interface Item {
  id: string;
  type: "file" | "folder";
  name: string;
  parent: string | null;
  body: Uint8Array;
  trashed: boolean;
}

export interface FakeBox {
  items: Map<string, Item>;
  sessions: Map<string, unknown>;
  fetchFn: FetchFn;
  /** Adds a file or folder as a person would; returns its id. */
  add(name: string, parent: string, body?: Uint8Array): string;
  files(): string[];
}

const sha1 = (b: Uint8Array, enc: "hex" | "base64" = "hex") => createHash("sha1").update(b).digest(enc);
const fail = (status: number, code: string, context_info?: unknown, headers: Record<string, string> = {}) => Response.json({ type: "error", status, code, ...(context_info ? { context_info } : {}) }, { status, headers });

export function fakeBox(opts: { token: string; total?: number; partSize?: number }): FakeBox {
  const items = new Map<string, Item>([["0", { id: "0", type: "folder", name: "All Files", parent: null, body: new Uint8Array(), trashed: false }]]);
  const sessions = new Map<string, { parent: string; name: string; id: string | null; size: number; parts: { offset: number; body: Uint8Array }[]; commits: number }>();
  let n = 1000;
  const live = (parent: string) => [...items.values()].filter((i) => i.parent === parent && !i.trashed);
  const taken = (parent: string, name: string) => live(parent).find((i) => i.name.toLowerCase() === name.toLowerCase());
  const used = () => [...items.values()].reduce((t, i) => t + i.body.byteLength, 0);
  const wire = (i: Item) => (i.type === "folder" ? { type: "folder", id: i.id, name: i.name } : { type: "file", id: i.id, name: i.name, size: i.body.byteLength, sha1: sha1(i.body), modified_at: "2026-12-22T10:00:00-08:00", item_status: "active" });
  const make = (type: Item["type"], name: string, parent: string, body: Uint8Array<ArrayBufferLike> = new Uint8Array()): Item => {
    const i: Item = { id: String(++n), type, name, parent, body, trashed: false };
    items.set(i.id, i);
    return i;
  };
  const badName = (name: string) => !name || /[/\\\u0000-\u001f]/.test(name) || name !== name.trim() || name === "." || name === "..";
  /** What is wrong with putting this name there. */
  const refuse = (parent: string, name: string, size: number, array = false): Response | null => {
    if (!items.has(parent)) return fail(404, "not_found");
    if (badName(name)) return fail(400, "item_name_invalid");
    const there = taken(parent, name);
    if (there) return fail(409, "item_name_in_use", { conflicts: array ? [wire(there)] : wire(there) });
    if (opts.total !== undefined && used() + size > opts.total) return fail(403, "storage_limit_exceeded");
    return null;
  };

  const fetchFn: FetchFn = async (input, init) => {
    const u = new URL(input);
    const method = init?.method ?? "GET";
    const h = new Headers(init?.headers);
    if (u.host === "dl.boxcloud.com") {
      if (h.has("authorization")) throw new Error("the token was sent to another host");
      const b = items.get(u.pathname.slice(3))!.body;
      const r = /^bytes=(\d+)-(\d*)$/.exec(h.get("range") ?? "");
      if (!r) return new Response(new Uint8Array(b));
      return new Response(new Uint8Array(b.subarray(Number(r[1]), r[2] ? Number(r[2]) + 1 : undefined)), { status: 206 });
    }
    if (h.get("authorization") !== `Bearer ${opts.token}`) return new Response(null, { status: 401, headers: { "www-authenticate": 'Bearer realm="Service", error="invalid_token"' } });
    const at = `${u.host}${u.pathname}`;
    const read = () => JSON.parse(String(init!.body)) as Record<string, never>;

    if (at === "api.box.com/2.0/users/me") return Response.json({ id: "1", login: "me@example.com", space_used: used(), space_amount: opts.total ?? -1 });
    if (at === "api.box.com/2.0/folders" && method === "POST") {
      const { name, parent } = read() as unknown as { name: string; parent: { id: string } };
      return refuse(parent.id, name, 0, true) ?? Response.json(wire(make("folder", name, parent.id)), { status: 201 });
    }
    const list = /^api\.box\.com\/2\.0\/folders\/(\d+)\/items$/.exec(at);
    if (list) {
      const f = items.get(list[1]!);
      if (!f || f.trashed) return fail(404, "not_found");
      const all = live(f.id).sort((a, b) => (a.type === b.type ? Number(a.id) - Number(b.id) : a.type === "folder" ? -1 : 1));
      const from = Number(u.searchParams.get("marker") ?? 0);
      const size = Number(u.searchParams.get("limit") ?? 100);
      return Response.json({ entries: all.slice(from, from + size).map(wire), limit: size, next_marker: from + size < all.length ? String(from + size) : null });
    }
    const dir = /^api\.box\.com\/2\.0\/folders\/(\d+)$/.exec(at);
    if (dir && method === "DELETE") {
      if (!items.has(dir[1]!)) return fail(404, "not_found");
      if (u.searchParams.get("recursive") !== "true" && live(dir[1]!).length) return fail(400, "folder_not_empty");
      const gone = (id: string): void => {
        for (const i of live(id)) gone(i.id);
        items.delete(id);
      };
      gone(dir[1]!);
      return new Response(null, { status: 204 });
    }
    if (at === "api.box.com/2.0/files/content" && method === "OPTIONS") {
      const { name, parent } = read() as unknown as { name: string; parent: { id: string } };
      return refuse(parent.id, name, 0) ?? Response.json({ upload_url: "https://upload.box.com/x", upload_token: "" });
    }

    const form = async (): Promise<{ attributes: { name: string; parent: { id: string } }; body: Uint8Array } | Response> => {
      const parts = [...(init!.body as FormData).entries()];
      if (parts[0]?.[0] !== "attributes") return fail(400, "metadata_after_file_contents");
      const body = new Uint8Array(await (parts[1]![1] as unknown as Blob).arrayBuffer());
      if (body.byteLength > 50_000_000) return fail(413, "request_entity_too_large");
      if (h.has("content-md5") && h.get("content-md5") !== sha1(body)) return fail(400, "bad_digest");
      return { attributes: JSON.parse(String(parts[0]![1])) as { name: string; parent: { id: string } }, body };
    };
    if (at === "upload.box.com/api/2.0/files/content" && method === "POST") {
      const f = await form();
      if (f instanceof Response) return f;
      const no = refuse(f.attributes.parent.id, f.attributes.name, f.body.byteLength);
      return no ?? Response.json({ total_count: 1, entries: [wire(make("file", f.attributes.name, f.attributes.parent.id, f.body))] }, { status: 201 });
    }
    const version = /^upload\.box\.com\/api\/2\.0\/files\/(\d+)\/content$/.exec(at);
    if (version && method === "POST") {
      const i = items.get(version[1]!);
      if (!i || i.trashed) return fail(404, "not_found");
      const f = await form();
      if (f instanceof Response) return f;
      if (opts.total !== undefined && used() - i.body.byteLength + f.body.byteLength > opts.total) return fail(403, "storage_limit_exceeded");
      Object.assign(i, { body: f.body, name: f.attributes.name });
      return Response.json({ total_count: 1, entries: [wire(i)] });
    }
    const start = /^upload\.box\.com\/api\/2\.0\/files\/(?:(\d+)\/)?upload_sessions$/.exec(at);
    if (start && method === "POST") {
      const b = read() as unknown as { folder_id?: string; file_size: number; file_name?: string };
      if (b.file_size < 20_000_000) return fail(400, "file_size_too_small");
      const old = start[1] ? items.get(start[1]) : undefined;
      if (!old) {
        const no = refuse(b.folder_id!, b.file_name!, b.file_size);
        if (no) return no;
      }
      const id = `S${++n}`;
      sessions.set(id, { parent: old?.parent ?? b.folder_id!, name: old?.name ?? b.file_name!, id: old?.id ?? null, size: b.file_size, parts: [], commits: 0 });
      const base = `https://upload-las.app.box.com/api/2.0/files/upload_sessions/${id}`;
      return Response.json({ id, type: "upload_session", part_size: opts.partSize ?? 8 * 1024 * 1024, session_endpoints: { upload_part: base, commit: `${base}/commit`, abort: base } }, { status: 201 });
    }
    const sess = /^upload-las\.app\.box\.com\/api\/2\.0\/files\/upload_sessions\/(S\d+)(\/commit|\/parts)?$/.exec(at);
    if (sess) {
      const s = sessions.get(sess[1]!);
      if (!s) return fail(404, "not_found");
      if (method === "DELETE") return sessions.delete(sess[1]!), new Response(null, { status: 204 });
      if (method === "PUT") {
        const body = new Uint8Array(init!.body as Uint8Array);
        const r = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(h.get("content-range") ?? "");
        const partSize = opts.partSize ?? 8 * 1024 * 1024;
        if (!r || Number(r[3]) !== s.size || Number(r[1]) % partSize || Number(r[2]) - Number(r[1]) + 1 !== body.byteLength || (body.byteLength !== partSize && Number(r[2]) !== s.size - 1)) return fail(416, "range_mismatch");
        if (h.get("digest") !== `sha=${sha1(body, "base64")}`) return fail(412, "digest_mismatch");
        // A part cannot be sent twice.
        if (s.parts.some((p) => p.offset === Number(r[1]))) return fail(409, "part_already_exists");
        s.parts.push({ offset: Number(r[1]), body });
        return Response.json({ part: { part_id: `P${s.parts.length}`, offset: Number(r[1]), size: body.byteLength, sha1: sha1(body) } });
      }
      if (sess[2] === "/parts") {
        const from = Number(u.searchParams.get("offset") ?? 0);
        const all = s.parts.map((p, i) => ({ part_id: `P${i + 1}`, offset: p.offset, size: p.body.byteLength, sha1: sha1(p.body) }));
        return Response.json({ entries: all.slice(from, from + Number(u.searchParams.get("limit") ?? 100)), offset: from, total_count: all.length });
      }
      // The first try finds the parts still being put together.
      if (s.commits++ === 0) return new Response(null, { status: 202, headers: { "retry-after": "0" } });
      const { parts } = read() as unknown as { parts: { part_id: string }[] };
      const whole = new Uint8Array(Buffer.concat(s.parts.sort((a, b) => a.offset - b.offset).map((p) => p.body)));
      if (parts.length !== s.parts.length || whole.byteLength !== s.size) return fail(400, "parts_mismatch");
      if (h.get("digest") !== `sha=${sha1(whole, "base64")}`) return fail(412, "digest_mismatch");
      // Names are unique in a folder, so a new file cannot take one that was taken meanwhile.
      const no = s.id ? null : refuse(s.parent, s.name, s.size);
      if (no) return no;
      sessions.delete(sess[1]!);
      const i = s.id ? items.get(s.id)! : make("file", s.name, s.parent);
      i.body = whole;
      return Response.json({ total_count: 1, entries: [wire(i)] }, { status: 201 });
    }

    const file = /^api\.box\.com\/2\.0\/files\/(\d+)(\/content)?$/.exec(at);
    const i = file ? items.get(file[1]!) : undefined;
    if (!i || i.type !== "file" || i.trashed) return fail(404, i?.trashed ? "trashed" : "not_found");
    if (method === "PUT") {
      const { name, parent } = read() as unknown as { name: string; parent: { id: string } };
      const there = taken(parent.id, name);
      if (there !== i) {
        const no = refuse(parent.id, name, 0);
        if (no) return no;
      }
      Object.assign(i, { name, parent: parent.id });
      return Response.json(wire(i));
    }
    if (method === "DELETE") return (i.trashed = true), (i.body = new Uint8Array()), new Response(null, { status: 204 });
    if (file![2]) return new Response(null, { status: 302, headers: { location: `https://dl.boxcloud.com/d/${i.id}` } });
    return Response.json(wire(i));
  };

  const pathOf = (i: Item): string => (i.parent === null ? "" : `${pathOf(items.get(i.parent)!)}/${i.name}`);
  return {
    items,
    sessions,
    fetchFn,
    add: (name, parent, body) => make(body ? "file" : "folder", name, parent, body).id,
    files: () => [...items.values()].filter((i) => i.type === "file" && !i.trashed).map(pathOf).sort(),
  };
}
