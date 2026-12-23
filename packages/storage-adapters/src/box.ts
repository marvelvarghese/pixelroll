import { hasherFor, hashOf } from "./hash.js";
import { checkKey, failure, rangedResponse, rangeHeader } from "./http.js";
import {
  AdapterError,
  defaultFetch,
  type AdapterCapabilities,
  type AdapterErrorCode,
  type FetchFn,
  type FileEntry,
  type GetOptions,
  type ListOptions,
  type ListPage,
  type Quota,
  type StorageAdapter,
  type StoredObject,
  type UploadOptions,
  type UploadSession,
  nameTaken,
  type PutOptions,
} from "./types.js";
import { heldFrom, partCount, partSize, type OpenUpload, type ResumableUploads } from "./resumable.js";
import { inPieces } from "./pieces.js";

// Box adapter (https://developer.box.com/reference, from Box's OpenAPI
// document). A file's `path` is its Box id. Box has no folder of its own for an
// app, so PixelRoll makes one; keys become folders and names under it.
//
// Box's event stream reports a moved, renamed or deleted folder without the
// files in it, so it cannot keep a file index: `delta` is false and the
// connection is listed again.

export interface BoxConfig {
  accessToken: string;
  /** Id of PixelRoll's folder. */
  folderId: string;
  /** `full` also lists and reads what is outside that folder. */
  access?: "app" | "full";
  label?: string;
}

const API = "https://api.box.com/2.0";
const UPLOAD = "https://upload.box.com/api/2.0";
const FIELDS = "id,type,name,size,sha1,modified_at,item_status";
/** Box takes no upload session for less than 20 MB, and advises one from 50 MB. */
const SESSION_FROM = 20_000_000;
const ONE_REQUEST = 50_000_000;
const PART = 8 * 1024 * 1024;
const ID_RE = /^\d{1,20}$/;

export const BOX_CAPABILITIES: AdapterCapabilities = {
  checksumKind: "sha1",
  quotaApi: true,
  objectLock: false,
  presign: false,
  uploadSession: true,
  delta: false,
  maxPartBytes: PART,
  // 1,000 calls a minute per user, of which 240 uploads.
  rateLimitHint: { requestsPerSecond: 8, concurrency: 4 },
};

interface Item {
  id: string;
  type?: "file" | "folder" | "web_link";
  name?: string;
  size?: number;
  sha1?: string;
  modified_at?: string;
  item_status?: string;
}

interface Problem {
  code?: string;
  context_info?: { conflicts?: Item | Item[] };
}

function problemOf(body: string): Problem {
  try {
    return (JSON.parse(body) as Problem | null) ?? {};
  } catch {
    return {};
  }
}

function classify(status: number, body: string): AdapterErrorCode | undefined {
  switch (problemOf(body).code) {
    case "storage_limit_exceeded":
      return "quota";
    case "operation_blocked_temporary":
    case "name_temporarily_reserved":
      return "unavailable";
    case "item_name_invalid":
    case "item_name_too_long":
      return "invalid";
  }
  // A digest that does not match what arrived: sent again, it can.
  return status === 412 ? "unavailable" : undefined;
}

/** The item whose name is in the way, from a 409. */
function conflictOf(body: string): Item | null {
  const p = problemOf(body);
  if (p.code !== "item_name_in_use") return null;
  const c = p.context_info?.conflicts;
  return (Array.isArray(c) ? c[0] : c) ?? null;
}

const base64 = (hex: string): string => btoa(String.fromCharCode(...(hex.match(/../g) ?? []).map((h) => parseInt(h, 16))));
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const same = (a: string, b: string) => a.normalize("NFC").toLowerCase() === b.normalize("NFC").toLowerCase();

type Todo = { id: string; name: string };
interface Walk {
  todo: Todo[];
  marker: string | null;
}

export class BoxAdapter implements StorageAdapter {
  readonly provider = "box";
  readonly label: string;
  readonly capabilities = BOX_CAPABILITIES;
  /** Folder ids by their path under PixelRoll's folder. */
  private readonly folders = new Map<string, string>();

  constructor(
    private readonly cfg: BoxConfig,
    private readonly fetchFn: FetchFn = defaultFetch,
  ) {
    this.label = cfg.label ?? `box:${cfg.folderId}`;
    this.folders.set("", this.checkId(cfg.folderId));
  }

  private failed(what: string, res: Response): Promise<AdapterError> {
    return failure(this.provider, what, res, classify, (b) => problemOf(b).code ?? null);
  }

  private call(url: string, init: RequestInit = {}): Promise<Response> {
    // Upload sessions name a server of their own; the token goes to Box only.
    const { protocol, hostname } = new URL(url);
    if (protocol !== "https:" || !hostname.endsWith(".box.com")) throw new AdapterError(this.provider, 502, "not a Box address", { code: "invalid" });
    return this.fetchFn(url, { ...init, headers: { ...(init.headers as Record<string, string>), authorization: `Bearer ${this.cfg.accessToken}` } });
  }

  private json(url: string, method: string, body: unknown): Promise<Response> {
    return this.call(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  }

  private checkId(path: string): string {
    if (!ID_RE.test(path)) throw new AdapterError(this.provider, 400, "invalid Box file id", { code: "invalid" });
    return path;
  }

  private stored(i: Item): StoredObject {
    const modified = Date.parse(i.modified_at ?? "");
    return { path: i.id, providerChecksum: i.sha1 ?? null, checksumKind: "sha1", sizeBytes: i.size ?? 0, modifiedAt: Number.isFinite(modified) ? modified : null };
  }

  private split(key: string): { dir: string; name: string } {
    checkKey(this.provider, key);
    const at = key.lastIndexOf("/");
    return { dir: key.slice(0, Math.max(0, at)), name: key.slice(at + 1) };
  }

  /** The folder a key is in, made if need be: a name that is taken comes back with whose it is. */
  private async folder(dir: string): Promise<string> {
    const known = this.folders.get(dir);
    if (known) return known;
    const { dir: up, name } = this.split(dir);
    const parent = await this.folder(up);
    const res = await this.json(`${API}/folders?fields=id`, "POST", { name, parent: { id: parent } });
    const body = res.status === 409 ? await res.clone().text() : "";
    const there = conflictOf(body);
    if (!res.ok && there?.type !== "folder") throw await this.failed("create folder", res);
    if (there) await res.body?.cancel();
    const id = there?.id ?? ((await res.json()) as Item).id;
    this.folders.set(dir, id);
    return id;
  }

  /** The folder a key is in, or null when it does not exist. */
  private async existingFolder(dir: string): Promise<string | null> {
    const known = this.folders.get(dir);
    if (known) return known;
    const { dir: up, name } = this.split(dir);
    const parent = await this.existingFolder(up);
    if (parent === null) return null;
    let marker: string | null = null;
    do {
      const page = await this.page(parent, 1000, marker);
      const found = page?.entries.find((i) => i.type === "folder" && same(i.name ?? "", name));
      if (found) {
        this.folders.set(dir, found.id);
        return found.id;
      }
      // Box lists folders before files.
      marker = page?.entries.some((i) => i.type !== "folder") ? null : (page?.next_marker ?? null);
    } while (marker);
    return null;
  }

  private async page(folder: string, limit: number, marker: string | null): Promise<{ entries: Item[]; next_marker?: string | null } | null> {
    const q = new URLSearchParams({ fields: FIELDS, usemarker: "true", limit: String(limit), ...(marker ? { marker } : {}) });
    const res = await this.call(`${API}/folders/${this.checkId(folder)}/items?${q.toString()}`);
    if (res.status === 404) {
      await res.body?.cancel();
      return null;
    }
    if (!res.ok) throw await this.failed("list", res);
    return (await res.json()) as { entries: Item[]; next_marker?: string | null };
  }

  private send(url: string, attributes: Record<string, unknown>, body: Uint8Array, contentType: string): Promise<Response> {
    const form = new FormData();
    // Box refuses a file that comes before its attributes.
    form.set("attributes", JSON.stringify(attributes));
    form.set("file", new Blob([new Uint8Array(body)], { type: contentType }), "file");
    // Named for MD5, it holds the SHA-1; Box refuses bytes that do not match it.
    return this.call(`${url}?fields=${FIELDS}`, { method: "POST", headers: { "content-md5": hashOf("sha1", body) }, body: form });
  }

  private async uploaded(what: string, res: Response): Promise<StoredObject> {
    if (!res.ok) throw await this.failed(what, res);
    const f = ((await res.json()) as { entries?: Item[] }).entries?.[0];
    if (!f?.id) throw new AdapterError(this.provider, 502, `${what} returned no file`);
    return this.stored(f);
  }

  async put(key: string, body: Uint8Array, contentType: string, opts: PutOptions = {}): Promise<StoredObject> {
    if (body.byteLength > ONE_REQUEST) return this.sendAll(await this.startUpload(key, { sizeBytes: body.byteLength, contentType, ...opts }), body);
    const { dir, name } = this.split(key);
    const res = await this.send(`${UPLOAD}/files/content`, { name, parent: { id: await this.folder(dir) } }, body, contentType);
    const there = res.status === 409 ? conflictOf(await res.clone().text()) : null;
    if (there?.type !== "file") return this.uploaded("upload", res);
    await res.body?.cancel();
    // Box never writes over a file by its name: that takes its id.
    if (opts.exclusive) throw nameTaken(this.provider);
    return this.uploaded("upload", await this.send(`${UPLOAD}/files/${this.checkId(there.id)}/content`, { name }, body, contentType));
  }

  async overwrite(path: string, body: Uint8Array, contentType: string): Promise<StoredObject> {
    if (body.byteLength > ONE_REQUEST) return this.sendAll(await this.session(`${UPLOAD}/files/${this.checkId(path)}/upload_sessions`, { file_size: body.byteLength }, body.byteLength, false), body);
    // The name is asked for with the bytes, and would rename the file if it were another.
    const item = await this.item(path);
    if (!item) throw new AdapterError(this.provider, 404, "overwrite failed (404)");
    return this.uploaded("overwrite", await this.send(`${UPLOAD}/files/${path}/content`, { name: item.name }, body, contentType));
  }

  private async sendAll(s: UploadSession, body: Uint8Array): Promise<StoredObject> {
    try {
      for (let at = 0; at < body.byteLength; at += s.partBytes) await s.write(body.subarray(at, at + s.partBytes));
      return await s.complete();
    } catch (err) {
      await s.abort().catch(() => undefined);
      throw err;
    }
  }

  async startUpload(key: string, opts: UploadOptions): Promise<UploadSession> {
    if (opts.sizeBytes < SESSION_FROM) return this.held(key, opts);
    const { dir, name } = this.split(key);
    const folder = await this.folder(dir);
    const url = `${UPLOAD}/files/upload_sessions`;
    const res = await this.json(url, "POST", { folder_id: folder, file_size: opts.sizeBytes, file_name: name });
    const there = res.status === 409 ? conflictOf(await res.clone().text()) : null;
    if (there?.type !== "file") return this.opened(res, opts.sizeBytes, true);
    await res.body?.cancel();
    if (opts.exclusive) throw nameTaken(this.provider);
    return this.session(`${UPLOAD}/files/${this.checkId(there.id)}/upload_sessions`, { file_size: opts.sizeBytes }, opts.sizeBytes, false);
  }

  /** Too small for a session of Box's: the parts are held here and sent as one file. */
  private held(key: string, opts: UploadOptions): UploadSession {
    this.split(key);
    const all = new Uint8Array(opts.sizeBytes);
    let at = 0;
    let done: StoredObject | null = null;
    return {
      partBytes: PART,
      write: async (part) => {
        if (at + part.byteLength > all.byteLength) throw new AdapterError(this.provider, 400, "more bytes than were announced", { code: "invalid" });
        all.set(part, at);
        at += part.byteLength;
      },
      complete: async () => {
        if (at !== all.byteLength) throw new AdapterError(this.provider, 400, "fewer bytes than were announced", { code: "invalid" });
        return (done = await this.put(key, all, opts.contentType, opts));
      },
      abort: async () => {
        if (done) await this.delete(done.path);
      },
    };
  }

  private async session(url: string, body: unknown, size: number, isNew: boolean): Promise<UploadSession> {
    return this.opened(await this.json(url, "POST", body), size, isNew);
  }

  private async opened(res: Response, size: number, isNew: boolean): Promise<UploadSession> {
    if (!res.ok) throw await this.failed("start upload", res);
    const s = (await res.json()) as { part_size?: number; session_endpoints?: { upload_part?: string; commit?: string; abort?: string } };
    const { upload_part: partUrl, commit, abort } = s.session_endpoints ?? {};
    if (!s.part_size || !partUrl || !commit || !abort) throw new AdapterError(this.provider, 502, "start upload returned no session");
    const whole = hasherFor("sha1");
    const parts: unknown[] = [];
    let sent = 0;
    let done: StoredObject | null = null;
    return {
      partBytes: s.part_size,
      write: async (part) => {
        const r = await this.call(partUrl, {
          method: "PUT",
          headers: { "content-type": "application/octet-stream", digest: `sha=${base64(hashOf("sha1", part))}`, "content-range": `bytes ${sent}-${sent + part.byteLength - 1}/${size}` },
          body: new Uint8Array(part),
        });
        if (!r.ok) throw await this.failed("upload", r);
        parts.push(((await r.json()) as { part: unknown }).part);
        whole.update(part);
        sent += part.byteLength;
      },
      complete: async () => {
        const digest = `sha=${base64(whole.digest())}`;
        for (let tries = 0; ; tries++) {
          const r = await this.call(commit, { method: "POST", headers: { "content-type": "application/json", digest }, body: JSON.stringify({ parts }) });
          // Box is still putting the parts together.
          if (r.status !== 202) return (done = await this.finished(await this.uploaded("finish upload", r)));
          await r.body?.cancel();
          if (tries >= 20) throw new AdapterError(this.provider, 503, "finish upload took too long");
          await sleep(Math.min(10, Number(r.headers.get("retry-after") ?? 1)) * 1000);
        }
      },
      abort: async () => {
        if (done) return isNew ? this.delete(done.path) : undefined;
        await (await this.call(abort, { method: "DELETE" })).body?.cancel();
      },
    };
  }

  private sessionUrl(u: OpenUpload, rest = ""): string {
    const url = u.ref.url ?? "";
    // The token goes along, so only to Box's own upload servers.
    if (!/^https:\/\/([a-z0-9-]+\.)*box\.com\/api\/2\.0\/files\/upload_sessions\/[A-Za-z0-9_-]+$/.test(url)) throw new AdapterError(this.provider, 400, "not a Box upload session", { code: "invalid" });
    return `${url}${rest}`;
  }

  /** The parts Box holds, by number, as a commit wants them; null when the session is gone. */
  private async sessionParts(u: OpenUpload): Promise<Map<number, unknown> | null> {
    const parts = new Map<number, unknown>();
    for (let offset = 0; ; ) {
      const res = await this.call(`${this.sessionUrl(u, "/parts")}?limit=1000&offset=${offset}`);
      if (res.status === 404 || res.status === 410) {
        await res.body?.cancel();
        return null;
      }
      if (!res.ok) throw await this.failed("list parts", res);
      const page = (await res.json()) as { entries?: { part_id: string; offset: number; size: number; sha1: string }[]; total_count?: number };
      for (const p of page.entries ?? []) {
        const n = p.offset / u.partBytes + 1;
        if (Number.isInteger(n) && n <= partCount(u) && p.size === partSize(u, n)) parts.set(n, p);
      }
      offset += page.entries?.length ?? 0;
      if (!page.entries?.length || offset >= (page.total_count ?? 0)) return parts;
    }
  }

  private readonly small = inPieces(this, async (dir) => {
    const id = await this.existingFolder(dir);
    if (id === null) return;
    const res = await this.call(`${API}/folders/${id}?recursive=true`, { method: "DELETE" });
    if (!res.ok && res.status !== 404) throw await this.failed("delete folder", res);
    await res.body?.cancel();
    for (const known of [...this.folders.keys()]) if (known === dir || known.startsWith(`${dir}/`)) this.folders.delete(known);
  });

  /**
   * Box's upload sessions, which last a week and need our token for each part.
   * They take no file under 20 MB; one that small is kept in pieces instead.
   */
  readonly resumable: ResumableUploads = {
    // Box's own limit depends on the plan, and it refuses the session when a file is over it.
    maxBytes: 500_000_000_000,
    open: async (key, opts) => {
      if (opts.sizeBytes < SESSION_FROM) return this.small.open(key, opts);
      const { dir, name } = this.split(key);
      const res = await this.json(`${UPLOAD}/files/upload_sessions`, "POST", { folder_id: await this.folder(dir), file_size: opts.sizeBytes, file_name: name });
      if (!res.ok) throw await this.failed("start upload", res);
      const s = (await res.json()) as { part_size?: number; session_endpoints?: { upload_part?: string } };
      if (!s.part_size) throw new AdapterError(this.provider, 502, "start upload returned no session");
      const u: OpenUpload = { key, sizeBytes: opts.sizeBytes, contentType: opts.contentType, partBytes: s.part_size, ref: { url: s.session_endpoints?.upload_part ?? "" } };
      this.sessionUrl(u);
      return u;
    },
    append: async (u, offset, part) => {
      if (u.ref.pieces) return this.small.append(u, offset, part);
      const res = await this.call(this.sessionUrl(u), {
        method: "PUT",
        headers: { "content-type": "application/octet-stream", digest: `sha=${base64(hashOf("sha1", part))}`, "content-range": `bytes ${offset}-${offset + part.byteLength - 1}/${u.sizeBytes}` },
        body: new Uint8Array(part),
      });
      if (res.ok) {
        await res.body?.cancel();
        return u;
      }
      const err = await this.failed("upload", res);
      // A part cannot be sent twice; it may be there from a try whose answer was lost.
      if ((res.status === 409 || res.status === 412) && (await this.sessionParts(u))?.has(offset / u.partBytes + 1)) return u;
      throw err;
    },
    held: async (u) => {
      if (u.ref.pieces) return this.small.held(u);
      const parts = await this.sessionParts(u);
      if (parts) return { ...heldFrom(u, parts.keys()), parts: null };
      return (await this.find(u.key))?.sizeBytes === u.sizeBytes ? { bytes: u.sizeBytes, parts: null } : null;
    },
    finish: async (u, sums) => {
      if (u.ref.pieces) return this.small.finish(u, sums);
      const parts = await this.sessionParts(u);
      if (!parts) {
        const done = await this.find(u.key);
        if (done) return done;
        throw new AdapterError(this.provider, 404, "the upload is gone");
      }
      const all = Array.from({ length: partCount(u) }, (_, i) => parts.get(i + 1));
      if (all.some((p) => p === undefined)) throw new AdapterError(this.provider, 400, `Box holds ${parts.size} of ${all.length} parts`, { code: "invalid" });
      if (!sums) throw new AdapterError(this.provider, 400, "Box puts a file together only when it is told its SHA-1", { code: "invalid" });
      for (let tries = 0; ; tries++) {
        const r = await this.call(this.sessionUrl(u, "/commit"), { method: "POST", headers: { "content-type": "application/json", digest: `sha=${base64(sums.sha1)}` }, body: JSON.stringify({ parts: all }) });
        // Box is still putting the parts together.
        if (r.status !== 202) return this.finished(await this.uploaded("finish upload", r));
        await r.body?.cancel();
        if (tries >= 20) throw new AdapterError(this.provider, 503, "finish upload took too long");
        await sleep(Math.min(10, Number(r.headers.get("retry-after") ?? 1)) * 1000);
      }
    },
    cancel: async (u) => {
      if (u.ref.pieces) return this.small.cancel(u);
      const res = await this.call(this.sessionUrl(u), { method: "DELETE" });
      if (!res.ok && res.status !== 404 && res.status !== 410) throw await this.failed("cancel upload", res);
      await res.body?.cancel();
      const done = u.exclusive ? null : await this.find(u.key);
      if (done) await this.delete(done.path);
    },
  };

  /** The answer to a commit need not name the size and SHA-1; the file does. */
  private async finished(o: StoredObject): Promise<StoredObject> {
    return o.providerChecksum && o.sizeBytes ? o : ((await this.head(o.path)) ?? o);
  }

  /** Box answers with a redirect to an address of its own that needs no token. It is followed by hand, so the token stays here. */
  async get(path: string, opts: GetOptions = {}): Promise<Response | null> {
    const range: Record<string, string> = opts.range ? { range: rangeHeader(opts.range) } : {};
    for (let tries = 0; ; tries++) {
      let res = await this.call(`${API}/files/${this.checkId(path)}/content`, { redirect: "manual", headers: range });
      if (res.status === 202 && tries < 5) {
        // Uploaded a moment ago, and not ready to be read.
        await res.body?.cancel();
        await sleep(Math.min(10, Number(res.headers.get("retry-after") ?? 1)) * 1000);
        continue;
      }
      if (res.status >= 300 && res.status < 400) {
        const target = res.headers.get("location");
        await res.body?.cancel();
        if (!target?.startsWith("https://")) throw new AdapterError(this.provider, 502, "download returned no address");
        res = await this.fetchFn(target, { headers: range });
      }
      if (res.status === 404) {
        await res.body?.cancel();
        return null;
      }
      if (res.status === 202) throw new AdapterError(this.provider, 503, "the file is not ready to be read yet");
      if (!res.ok) throw await this.failed("download", res);
      return rangedResponse(res, opts.range);
    }
  }

  private async item(path: string): Promise<Item | null> {
    const res = await this.call(`${API}/files/${this.checkId(path)}?fields=${FIELDS}`);
    if (res.status === 404) {
      await res.body?.cancel();
      return null;
    }
    if (!res.ok) throw await this.failed("metadata", res);
    const i = (await res.json()) as Item;
    return i.item_status && i.item_status !== "active" ? null : i;
  }

  async head(path: string): Promise<StoredObject | null> {
    const i = await this.item(path);
    return i && this.stored(i);
  }

  /** Box's check before an upload says whether a name is taken, and by what. */
  async find(key: string): Promise<StoredObject | null> {
    const { dir, name } = this.split(key);
    const folder = await this.existingFolder(dir);
    if (folder === null) return null;
    const res = await this.json(`${API}/files/content`, "OPTIONS", { name, parent: { id: folder } });
    if (res.ok) {
      await res.body?.cancel();
      return null;
    }
    const there = res.status === 409 ? conflictOf(await res.clone().text()) : null;
    if (!there) throw await this.failed("find", res);
    await res.body?.cancel();
    return there.type === "file" ? this.head(there.id) : null;
  }

  async delete(path: string): Promise<void> {
    const res = await this.call(`${API}/files/${this.checkId(path)}`, { method: "DELETE" });
    if (!res.ok && res.status !== 404) throw await this.failed("delete", res);
    await res.body?.cancel();
  }

  async move(path: string, key: string): Promise<StoredObject | null> {
    const { dir, name } = this.split(key);
    const res = await this.json(`${API}/files/${this.checkId(path)}?fields=${FIELDS}`, "PUT", { name, parent: { id: await this.folder(dir) } });
    if (res.status === 404) {
      await res.body?.cancel();
      return null;
    }
    if (!res.ok) throw await this.failed("move", res);
    return this.stored((await res.json()) as Item);
  }

  async list(opts: ListOptions = {}): Promise<ListPage> {
    const prefix = opts.prefix ?? "";
    const full = this.cfg.access === "full";
    let walk: Walk;
    if (opts.cursor) {
      try {
        walk = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(opts.cursor), (c) => c.charCodeAt(0)))) as Walk;
      } catch {
        throw new AdapterError(this.provider, 400, "invalid cursor", { code: "invalid" });
      }
    } else {
      walk = { todo: [{ id: full ? "0" : this.cfg.folderId, name: "" }], marker: null };
      // Straight to the folder a prefix names, when only our own files count.
      const dir = prefix.slice(0, Math.max(0, prefix.lastIndexOf("/")));
      if (dir && !full) {
        const id = await this.existingFolder(dir);
        if (id === null) return { entries: [], cursor: null };
        walk.todo = [{ id, name: `${dir}/` }];
      }
    }
    const at = walk.todo.pop();
    if (!at) return { entries: [], cursor: null };
    // A folder removed since it was seen has no page.
    const page = await this.page(at.id, Math.min(1000, Math.max(1, opts.limit ?? 1000)), walk.marker);
    const entries: FileEntry[] = [];
    const folders: Todo[] = [];
    for (const i of page?.entries ?? []) {
      const name = `${at.name}${i.name ?? i.id}`;
      // Our own folder's files are named from it, wherever it is.
      if (i.type === "folder") folders.push({ id: i.id, name: i.id === this.cfg.folderId ? "" : `${name}/` });
      else if (i.type === "file" && name.startsWith(prefix)) entries.push({ ...this.stored(i), name });
    }
    const marker = page?.next_marker ?? null;
    // Its folders go under it, so that it stays last until it is done.
    const todo = [...walk.todo, ...folders, ...(marker ? [at] : [])];
    return { entries, cursor: todo.length ? btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify({ todo, marker } satisfies Walk)))) : null };
  }

  async quota(): Promise<Quota | null> {
    const res = await this.call(`${API}/users/me?fields=space_used,space_amount`);
    if (!res.ok) throw await this.failed("quota", res);
    const u = (await res.json()) as { space_used?: number; space_amount?: number };
    // Unlimited accounts report -1 or a number no account can reach.
    const total = u.space_amount;
    return { usedBytes: u.space_used ?? null, totalBytes: total !== undefined && total > 0 && total < 9e14 ? total : null };
  }
}

/** PixelRoll's folder in the root of a Box, made or found; returns its id. */
export async function createBoxFolder(accessToken: string, name: string, fetchFn: FetchFn = defaultFetch): Promise<string> {
  const res = await fetchFn(`${API}/folders?fields=id`, { method: "POST", headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" }, body: JSON.stringify({ name, parent: { id: "0" } }) });
  const there = res.status === 409 ? conflictOf(await res.clone().text()) : null;
  if (there?.type === "folder") {
    await res.body?.cancel();
    return there.id;
  }
  if (!res.ok) throw await failure("box", "folder create", res, classify, (b) => problemOf(b).code ?? null);
  return ((await res.json()) as Item).id;
}
