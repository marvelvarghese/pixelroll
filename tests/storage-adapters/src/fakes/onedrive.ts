import { hashOf, type FetchFn } from "@saas/storage-adapters";

// An in-memory OneDrive behind Microsoft Graph v1.0: items by id, path
// addressing under special/approot, downloads by redirect to a second host
// that refuses the token, sequential upload fragments of 320 KiB multiples,
// and a delta log whose items carry no path.

interface Item {
  id: string;
  name: string;
  parent: string | null;
  body: Uint8Array | null; // null for a folder
}

export interface FakeOneDrive {
  items: Map<string, Item>;
  sessions: Map<string, unknown>;
  fetchFn: FetchFn;
  /** Adds a file or folder as a person would; returns its id. */
  add(name: string, parent: string, body?: Uint8Array): string;
  remove(id: string): void;
  expireCursors(): void;
  files(): string[];
}

const G = "/v1.0/me/drive";
const fail = (status: number, code: string, headers: Record<string, string> = {}) => Response.json({ error: { code, message: code } }, { status, headers });

export function fakeOneDrive(opts: { token: string; total?: number; access?: "app" | "full" }): FakeOneDrive {
  const items = new Map<string, Item>([["ROOT", { id: "ROOT", name: "root", parent: null, body: null }]]);
  const sessions = new Map<string, { parent: string; name: string; id: string | null; size: number | null; got: Uint8Array[]; at: number; only: boolean }>();
  const log: string[] = [];
  let n = 0;
  let epoch = 1;
  const newId = () => `ABC!${++n}`;
  const used = () => [...items.values()].reduce((t, i) => t + (i.body?.byteLength ?? 0), 0);
  const child = (parent: string, name: string) => [...items.values()].find((i) => i.parent === parent && i.name.toLowerCase() === name.toLowerCase());
  const add = (name: string, parent: string, body: Uint8Array | null = null): string => {
    const id = newId();
    items.set(id, { id, name, parent, body });
    log.push(id);
    return id;
  };
  const approot = (): string => {
    const apps = child("ROOT", "Apps")?.id ?? add("Apps", "ROOT");
    return child(apps, "PixelRoll")?.id ?? add("PixelRoll", apps);
  };
  const under = (id: string, top: string): boolean => {
    for (let at: string | null = id; at; at = items.get(at)?.parent ?? null) if (at === top) return true;
    return false;
  };
  const wire = (i: Item) => ({
    id: i.id,
    name: i.name,
    size: i.body?.byteLength ?? 0,
    lastModifiedDateTime: "2026-12-22T10:00:00Z",
    ...(i.body ? { file: { mimeType: "x", hashes: { quickXorHash: hashOf("quickxor", i.body) } } } : { folder: { childCount: 0 } }),
    ...(i.parent ? { parentReference: { id: i.parent } } : { root: {} }),
  });
  const save = (parent: string, name: string, body: Uint8Array): Response => {
    if (/["*:<>?\\|]/.test(name)) return fail(400, "invalidRequest");
    const old = child(parent, name);
    if (opts.total !== undefined && used() + body.byteLength > opts.total) return fail(507, "insufficientStorage");
    const id = old?.id ?? add(name, parent, body);
    if (old) {
      old.body = body;
      log.push(id);
    }
    return Response.json(wire(items.get(id)!), { status: old ? 200 : 201 });
  };
  /** Walks a path under a folder, making folders on the way when asked. */
  const walk = (top: string, parts: string[], make: boolean): string | null => {
    let at = top;
    for (const p of parts) {
      const next = child(at, p)?.id ?? (make ? add(p, at) : null);
      if (!next) return null;
      at = next;
    }
    return at;
  };
  const page = (all: object[], url: URL, size: number) => {
    const from = Number(url.searchParams.get("$skiptoken") ?? 0);
    const next = new URL(url);
    next.searchParams.set("$skiptoken", String(from + size));
    return Response.json({ value: all.slice(from, from + size), ...(from + size < all.length ? { "@odata.nextLink": next.toString() } : {}) });
  };

  const fetchFn: FetchFn = async (input, init) => {
    const u = new URL(input);
    const method = init?.method ?? "GET";
    const h = new Headers(init?.headers);
    if (u.host === "files.1drv.test") {
      if (h.has("authorization")) return new Response("token sent to the download host", { status: 401 });
      const i = items.get(u.searchParams.get("id")!);
      if (!i?.body) return new Response(null, { status: 404 });
      const r = /^bytes=(\d+)-(\d*)$/.exec(h.get("range") ?? "");
      return r ? new Response(i.body.slice(Number(r[1]), r[2] ? Number(r[2]) + 1 : undefined), { status: 206 }) : new Response(i.body);
    }
    if (u.host === "up.1drv.test") {
      if (h.has("authorization")) return new Response("token sent to the upload host", { status: 401 });
      const s = sessions.get(u.pathname.slice(1));
      if (!s) return fail(404, "itemNotFound");
      if (method === "DELETE") return sessions.delete(u.pathname.slice(1)), new Response(null, { status: 204 });
      if (method === "GET") return Response.json({ expirationDateTime: "2027-01-01T00:00:00Z", nextExpectedRanges: [`${s.at}-`] });
      const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(h.get("content-range") ?? "")!;
      const body = new Uint8Array(init!.body as Uint8Array);
      const [from, to, size] = [Number(m[1]), Number(m[2]) + 1, Number(m[3])];
      if (from !== s.at) return fail(416, "invalidRange");
      if (to - from !== body.byteLength || (s.size !== null && s.size !== size)) return fail(400, "invalidRequest");
      if (to !== size && body.byteLength % (320 * 1024)) return fail(400, "invalidRequest");
      s.size = size;
      s.got.push(body);
      s.at = to;
      if (to < size) return Response.json({ nextExpectedRanges: [`${to}-`] }, { status: 202 });
      if (s.only && child(s.parent, s.name)) return fail(409, "nameAlreadyExists");
      sessions.delete(u.pathname.slice(1));
      return save(s.parent, s.name, new Uint8Array(Buffer.concat(s.got)));
    }
    if (h.get("authorization") !== `Bearer ${opts.token}`) return fail(401, "InvalidAuthenticationToken");
    if (u.pathname === G) return Response.json({ quota: { used: used(), total: opts.total ?? 5_000_000_000 } });

    // Which item, and what is asked of it.
    const path = u.pathname.slice(G.length);
    let id: string | null = null;
    let rest = "";
    let missing: { parent: string; name: string } | null = null;
    const special = /^\/special\/approot(?::\/(.+?):)?(\/[A-Za-z]+)?$/.exec(path);
    const byId = /^\/items\/([^/]+)(\/[A-Za-z]+)?$/.exec(path);
    if (special) {
      rest = special[2] ?? "";
      const parts = special[1] ? special[1].split("/").map(decodeURIComponent) : [];
      const make = rest === "/content" || rest === "/createUploadSession";
      if (make && method !== "GET") {
        const parent = walk(approot(), parts.slice(0, -1), true)!;
        missing = { parent, name: parts[parts.length - 1]! };
        id = child(parent, missing.name)?.id ?? null;
      } else id = walk(approot(), parts, false);
    } else if (byId) {
      id = items.has(decodeURIComponent(byId[1]!)) ? decodeURIComponent(byId[1]!) : null;
      rest = byId[2] ?? "";
    } else if (/^\/root(\/[A-Za-z]+)?$/.test(path)) {
      if (opts.access !== "full") return fail(403, "accessDenied");
      id = "ROOT";
      rest = path.slice(5);
    }
    if (id && opts.access !== "full" && !under(id, approot())) return fail(403, "accessDenied");
    if (rest === "/content" && method === "PUT") {
      const target = missing ?? (id ? { parent: items.get(id)!.parent!, name: items.get(id)!.name } : null);
      return target ? save(target.parent, target.name, new Uint8Array(init!.body as Uint8Array)) : fail(404, "itemNotFound");
    }
    if (rest === "/createUploadSession") {
      const target = missing ?? (id ? { parent: items.get(id)!.parent!, name: items.get(id)!.name } : null);
      if (!target) return fail(404, "itemNotFound");
      const s = `s${++n}`;
      const only = String(init?.body ?? "").includes('"@microsoft.graph.conflictBehavior":"fail"');
      if (only && child(target.parent, target.name)) return fail(409, "nameAlreadyExists");
      sessions.set(s, { ...target, id, size: null, got: [], at: 0, only });
      return Response.json({ uploadUrl: `https://up.1drv.test/${s}` });
    }
    if (!id) return fail(404, "itemNotFound");
    const item = items.get(id)!;
    if (rest === "/content") return new Response(null, { status: 302, headers: { location: `https://files.1drv.test/d?id=${encodeURIComponent(id)}` } });
    if (rest === "/children" && method === "POST") {
      const { name } = JSON.parse(String(init!.body)) as { name: string };
      return child(id, name) ? fail(409, "nameAlreadyExists") : Response.json(wire(items.get(add(name, id))!), { status: 201 });
    }
    if (rest === "/children") return page([...items.values()].filter((i) => i.parent === id).map(wire), u, Number(u.searchParams.get("$top") ?? 200));
    if (rest === "/delta") {
      const token = u.searchParams.get("token")!;
      const link = (at: number) => `https://graph.microsoft.com${u.pathname}?token=${epoch}.${at}`;
      if (token === "latest") return Response.json({ value: [], "@odata.deltaLink": link(log.length) });
      const [e, at] = token.split(".").map(Number) as [number, number];
      if (e !== epoch) return fail(410, "resyncRequired");
      const slice = log.slice(at, at + 200);
      // As Graph does: every change listed, folders too, and never a path.
      const value = slice.filter((x) => gone.has(x) || under(x, id!)).map((x) => (items.has(x) ? wire(items.get(x)!) : { id: x, deleted: {} }));
      const to = at + slice.length;
      return Response.json({ value, ...(to < log.length ? { "@odata.nextLink": link(to) } : { "@odata.deltaLink": link(to) }) });
    }
    if (method === "PATCH") {
      const { name, parentReference } = JSON.parse(String(init!.body)) as { name: string; parentReference: { id: string } };
      if (/["*:<>?\\|]/.test(name)) return fail(400, "invalidRequest");
      if (!items.has(parentReference.id)) return fail(404, "itemNotFound");
      const there = child(parentReference.id, name);
      if (there && there.id !== id) return fail(409, "nameAlreadyExists");
      Object.assign(item, { name, parent: parentReference.id });
      log.push(id);
      return Response.json(wire(item));
    }
    if (method === "DELETE") return remove(id), new Response(null, { status: 204 });
    return Response.json(wire(item));
  };
  const gone = new Set<string>();
  const remove = (id: string): void => {
    for (const i of [...items.values()]) if (i.parent === id) remove(i.id);
    items.delete(id);
    gone.add(id);
    log.push(id);
  };
  return { items, sessions, fetchFn, add, remove, expireCursors: () => void epoch++, files: () => [...items.values()].filter((i) => i.body).map((i) => i.name) };
}
