import { createHash } from "node:crypto";
import type { FetchFn } from "@saas/storage-adapters";

// An in-memory pCloud, from docs.pcloud.com: a 200 with a `result` for
// everything, names that mind their case, a file that keeps its id when it is
// replaced, uploads by form with the parameters first, downloads from another
// host. All requests share one connection, and as in pCloud the first sign-in
// on it is the one that counts until a request says `logout`.

interface Item {
  id: number;
  folder: boolean;
  name: string;
  parent: number | null;
  body: Uint8Array;
}

export interface FakePCloud {
  /** By access token, the account's files as paths. */
  files(token: string): string[];
  bytes(token: string, path: string): Uint8Array | undefined;
  add(token: string, name: string, parent: number, body?: Uint8Array): number;
  fetchFn: FetchFn;
}

const sha1 = (b: Uint8Array) => createHash("sha1").update(b).digest("hex");
const no = (result: number) => Response.json({ result, error: "no" }, { headers: { "x-error": String(result) } });

async function bytesOf(body: unknown): Promise<Uint8Array> {
  return new Uint8Array(await new Response(body as BodyInit).arrayBuffer());
}

export function fakePCloud(opts: { tokens: string[]; host?: string; quota?: number }): FakePCloud {
  const accounts = new Map(opts.tokens.map((t) => [t, new Map<number, Item>([[0, { id: 0, folder: true, name: "/", parent: null, body: new Uint8Array() }]])]));
  let n = 100;
  let signedIn: string | null = null;
  const wire = (i: Item) => ({ name: i.name, isfolder: i.folder, parentfolderid: i.parent, modified: "Wed, 02 Oct 2013 14:29:11 +0000", ...(i.folder ? { folderid: i.id } : { fileid: i.id, size: i.body.byteLength }) });
  const add = (all: Map<number, Item>, name: string, parent: number, body?: Uint8Array): number => {
    const old = [...all.values()].find((i) => i.parent === parent && i.name === name && i.folder === !body);
    if (old) return (old.body = body ?? old.body), old.id;
    all.set(++n, { id: n, folder: !body, name, parent, body: body ?? new Uint8Array() });
    return n;
  };

  const fetchFn: FetchFn = async (input, init) => {
    const u = new URL(input);
    const h = new Headers(init?.headers);
    if (u.host === "c63.pcloud.com") {
      const [, token, id] = u.pathname.split("/");
      const body = accounts.get(token!)!.get(Number(id))!.body;
      const r = /^bytes=(\d+)-(\d*)$/.exec(h.get("range") ?? "");
      return r ? new Response(new Uint8Array(body.subarray(Number(r[1]), r[2] ? Number(r[2]) + 1 : undefined)), { status: 206 }) : new Response(new Uint8Array(body));
    }
    if (u.host !== (opts.host ?? "api.pcloud.com")) throw new Error(`the account is not on ${u.host}`);
    if (u.search) throw new Error("parameters, the token among them, were put in the address");
    let p: URLSearchParams;
    let file: { name: string; body: Uint8Array } | null = null;
    const boundary = /boundary=(\S+)/.exec(h.get("content-type") ?? "")?.[1];
    if (boundary) {
      p = new URLSearchParams();
      const raw = Buffer.from(await bytesOf(init!.body));
      let at = 0;
      for (;;) {
        const start = raw.indexOf(`--${boundary}\r\n`, at);
        if (start < 0) break;
        const split = raw.indexOf("\r\n\r\n", start);
        const end = raw.indexOf(`\r\n--${boundary}`, split);
        const head = raw.subarray(start, split).toString("utf8");
        const body = raw.subarray(split + 4, end);
        const name = / name="([^"]*)"/.exec(head)![1]!;
        const filename = /filename="([^"]*)"/.exec(head)?.[1];
        if (filename !== undefined) file = { name: filename, body: new Uint8Array(body) };
        // What comes after the file is not read.
        else if (!file) p.set(name, body.toString("utf8"));
        at = end;
      }
    } else p = new URLSearchParams(String(init?.body));

    if (p.get("logout")) signedIn = null;
    if (signedIn === null) {
      const token = p.get("access_token");
      if (!token) return no(1000);
      if (!accounts.has(token)) return no(2094);
      signedIn = token;
    }
    const token = signedIn;
    const all = accounts.get(token)!;
    const used = () => [...all.values()].reduce((t, i) => t + i.body.byteLength, 0);
    const folder = all.get(Number(p.get("folderid")));
    const target = all.get(Number(p.get("fileid")));
    const isFile = target && !target.folder;

    switch (u.pathname.slice(1)) {
      case "userinfo":
        return Response.json({ result: 0, email: `${token}@example.com`, quota: opts.quota ?? 10_000_000_000, usedquota: used() });
      case "createfolderifnotexists":
        if (!folder?.folder) return no(2002);
        if (/[/\\]/.test(p.get("name")!)) return no(2001);
        return Response.json({ result: 0, metadata: wire(all.get(add(all, p.get("name")!, folder.id))!) });
      case "deletefolderrecursive": {
        if (!folder?.folder) return no(2005);
        const gone = (id: number): void => {
          for (const i of [...all.values()]) if (i.parent === id) gone(i.id);
          all.delete(id);
        };
        gone(folder.id);
        return Response.json({ result: 0, deletedfiles: 0, deletedfolders: 1 });
      }
      case "listfolder":
        if (!folder?.folder) return no(2005);
        return Response.json({ result: 0, metadata: { ...wire(folder), contents: [...all.values()].filter((i) => i.parent === folder.id && (!p.get("nofiles") || i.folder)).map(wire) } });
      case "uploadfile":
        if (!folder?.folder) return no(2005);
        if (!file) return no(1001);
        if (opts.quota !== undefined && used() + file.body.byteLength > opts.quota) return no(2008);
        if (p.get("renameifexists") === "1" && [...all.values()].some((i) => i.parent === folder.id && i.name === file!.name)) file.name = file.name.replace(/(\.[^.]*)?$/, " (1)$1");
        return Response.json({ result: 0, metadata: [wire(all.get(add(all, file.name, folder.id, file.body))!)] });
      case "stat":
        return isFile ? Response.json({ result: 0, metadata: wire(target) }) : no(2009);
      case "checksumfile":
        return isFile ? Response.json({ result: 0, sha1: sha1(target.body), metadata: wire(target) }) : no(2009);
      case "getfilelink":
        return isFile ? Response.json({ result: 0, hosts: ["c63.pcloud.com", "c1.pcloud.com"], path: `/${token}/${target.id}` }) : no(2009);
      case "renamefile": {
        const to = all.get(Number(p.get("tofolderid")));
        if (!isFile) return no(2009);
        if (!to?.folder) return no(2005);
        for (const i of [...all.values()]) if (i !== target && !i.folder && i.parent === to.id && i.name === p.get("toname")) all.delete(i.id);
        Object.assign(target, { parent: to.id, name: p.get("toname")! });
        return Response.json({ result: 0, metadata: wire(target) });
      }
      case "deletefile":
        if (!isFile) return no(2009);
        all.delete(target.id);
        return Response.json({ result: 0, metadata: wire(target) });
      default:
        throw new Error(`the fake has no ${u.pathname}`);
    }
  };

  const pathOf = (all: Map<number, Item>, i: Item): string => (i.parent === null ? "" : `${pathOf(all, all.get(i.parent)!)}/${i.name}`);
  const list = (token: string) => [...accounts.get(token)!.values()].filter((i) => !i.folder).map((i) => [pathOf(accounts.get(token)!, i), i.body] as const);
  return {
    files: (t) => list(t).map(([p]) => p).sort(),
    bytes: (t, path) => list(t).find(([p]) => p === path)?.[1],
    add: (t, name, parent, body) => add(accounts.get(t)!, name, parent, body),
    fetchFn,
  };
}
