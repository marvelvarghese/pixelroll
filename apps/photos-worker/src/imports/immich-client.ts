import { safeEndpoint } from "../ai/safe-endpoint.js";
import { SourceError } from "./job.js";

// An Immich server as an import sees it (PXM-2): read-only calls, with a key a
// person made there. The address was typed in, so it is checked before every
// call and no redirect is followed. What the server says is never passed on in
// words of its own: it could quote the key.
//
// Written against Immich 4.0.1's own API description, and tried against a real
// server. Versions 2 and later have every call used here.

export interface ImmichAsset {
  id: string;
  ownerId: string;
  type: string;
  originalFileName: string;
  originalMimeType?: string | null;
  fileCreatedAt: string;
  localDateTime: string;
  isFavorite: boolean;
  isTrashed: boolean;
  isOffline: boolean;
  visibility: string;
  checksum: string;
  livePhotoVideoId?: string | null;
  exifInfo?: { fileSizeInByte?: number | null; dateTimeOriginal?: string | null; timeZone?: string | null; latitude?: number | null; longitude?: number | null; description?: string | null; rating?: number | null } | null;
}
export interface ImmichAlbum {
  id: string;
  albumName: string;
  description?: string | null;
  /** Before version 4. */
  ownerId?: string;
  albumUsers?: { user: { id: string }; role: string }[];
}

/** The oldest major version these calls were made for. */
export const OLDEST_MAJOR = 2;
export const REQUIRED = ["asset.read", "asset.download", "album.read", "user.read"];
export const OPTIONAL = ["asset.statistics", "tag.read", "person.read"];

const MAX_JSON = 24 * 1024 * 1024;
const ANSWER_MS = 60_000;
const UUID_RE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The address to keep: the server's own, without the `/api` some people copy with it. */
export function immichAddress(raw: string): { ok: true; url: string } | { ok: false; problem: string } {
  const e = safeEndpoint(raw);
  return e.ok ? { ok: true, url: e.url.replace(/\/api$/, "") } : e;
}

export class ImmichClient {
  constructor(
    private readonly url: string,
    private readonly key: string,
  ) {}

  private async call(path: string, init: { method?: string; body?: string; headers?: Record<string, string> } = {}): Promise<Response> {
    const at = immichAddress(this.url);
    if (!at.ok) throw new SourceError("unsupported");
    // For the answer to begin: a file may then take as long as it needs.
    const slow = new AbortController();
    const timer = setTimeout(() => slow.abort(), ANSWER_MS);
    let res: Response;
    try {
      res = await fetch(`${at.url}/api${path}`, { ...init, redirect: "manual", signal: slow.signal, headers: { accept: "application/json", "x-api-key": this.key, ...(init.body ? { "content-type": "application/json" } : {}), ...init.headers } });
    } catch {
      throw new SourceError("unavailable");
    } finally {
      clearTimeout(timer);
    }
    if (res.ok) return res;
    await res.body?.cancel().catch(() => undefined);
    const { status } = res;
    if (status === 401 || status === 403) throw new SourceError("refused", status);
    if (status === 404 || status === 400) throw new SourceError("not_found", status);
    throw new SourceError(status >= 500 || status === 429 || status === 408 ? "unavailable" : "unsupported", status);
  }

  private async json<T>(path: string, body?: unknown): Promise<T> {
    const res = await this.call(path, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) });
    const decoder = new TextDecoder();
    let text = "";
    let size = 0;
    try {
      for await (const c of res.body! as unknown as AsyncIterable<Uint8Array>) {
        if ((size += c.byteLength) > MAX_JSON) throw new SourceError("unsupported");
        text += decoder.decode(c, { stream: true });
      }
    } catch (err) {
      throw err instanceof SourceError ? err : new SourceError("unavailable");
    }
    try {
      return JSON.parse(text + decoder.decode()) as T;
    } catch {
      throw new SourceError("unsupported");
    }
  }

  async version(): Promise<{ major: number; text: string }> {
    const v = await this.json<{ major?: unknown; minor?: unknown; patch?: unknown }>("/server/version");
    if (![v?.major, v?.minor, v?.patch].every(Number.isSafeInteger)) throw new SourceError("unsupported");
    return { major: v.major as number, text: `${v.major}.${v.minor}.${v.patch}` };
  }

  async me(): Promise<{ id: string; name: string }> {
    const u = await this.json<{ id?: unknown; name?: unknown }>("/users/me");
    if (typeof u?.id !== "string" || !UUID_RE.test(u.id)) throw new SourceError("unsupported");
    return { id: u.id, name: typeof u.name === "string" ? u.name.slice(0, 200) : "" };
  }

  /** What the key may do; null when the server cannot say. */
  async permissions(): Promise<string[] | null> {
    try {
      const k = await this.json<{ permissions?: unknown }>("/api-keys/me");
      return Array.isArray(k?.permissions) ? k.permissions.filter((p) => typeof p === "string") : null;
    } catch (err) {
      if (err instanceof SourceError && err.code === "not_found") return null;
      throw err;
    }
  }

  counts(): Promise<{ images: number; videos: number }> {
    return this.json("/assets/statistics");
  }

  /** An asset as this code takes it to be, or null: what a server sends is not always what it should. */
  static sound(a: unknown): ImmichAsset | null {
    const x = a as Partial<Record<keyof ImmichAsset, unknown>> | null;
    const text = (v: unknown): v is string => typeof v === "string";
    if (!x || !text(x.id) || !UUID_RE.test(x.id) || !text(x.ownerId) || !text(x.originalFileName) || !text(x.visibility) || !text(x.checksum)) return null;
    const e = (x.exifInfo && typeof x.exifInfo === "object" ? x.exifInfo : {}) as Record<string, unknown>;
    const [size, lat, lon, rating] = [e.fileSizeInByte, e.latitude, e.longitude, e.rating];
    const or = <T>(v: unknown, is: (v: unknown) => v is T): T | null => (is(v) ? v : null);
    const number = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
    return {
      id: x.id, ownerId: x.ownerId, type: String(x.type), originalFileName: x.originalFileName, originalMimeType: or(x.originalMimeType, text), fileCreatedAt: or(x.fileCreatedAt, text) ?? "", localDateTime: or(x.localDateTime, text) ?? "",
      isFavorite: x.isFavorite === true, isTrashed: x.isTrashed === true, isOffline: x.isOffline === true, visibility: x.visibility, checksum: x.checksum, livePhotoVideoId: text(x.livePhotoVideoId) && UUID_RE.test(x.livePhotoVideoId) ? x.livePhotoVideoId : null,
      exifInfo: { fileSizeInByte: number(size) && Number.isSafeInteger(size) && size >= 0 ? size : null, dateTimeOriginal: or(e.dateTimeOriginal, text), timeZone: or(e.timeZone, text), latitude: or(lat, number), longitude: or(lon, number), description: or(e.description, text), rating: or(rating, number) },
    };
  }

  /**
   * A page of photos; what is locked or in the trash there is never among them.
   * `broken`: those the server says something unreadable about, by id where they have one.
   */
  async search(what: { albumIds?: string[]; tagIds?: string[]; personIds?: string[]; withExif?: boolean }, page: number, size: number): Promise<{ items: ImmichAsset[]; broken: (string | null)[]; next: number | null }> {
    const r = await this.json<{ assets?: { items?: unknown; nextPage?: unknown } }>("/search/metadata", { ...what, page, size });
    const items = r?.assets?.items;
    if (!Array.isArray(items)) throw new SourceError("unsupported");
    const next = Number(r.assets!.nextPage);
    const sound = items.map((i: unknown) => ImmichClient.sound(i));
    const broken = items.filter((_i, n) => !sound[n]).map((i: unknown) => {
      const id = (i as { id?: unknown } | null)?.id;
      return typeof id === "string" && UUID_RE.test(id) ? id : null;
    });
    return { items: sound.filter((i) => i !== null), broken, next: next > page ? next : null };
  }

  async asset(id: string): Promise<ImmichAsset> {
    const a = ImmichClient.sound(await this.json<unknown>(`/assets/${encodeURIComponent(id)}`));
    if (!a) throw new SourceError("not_found");
    return a;
  }

  /** Albums; `shared` for those of other people too, which older versions list only when asked. */
  async albums(shared = false): Promise<ImmichAlbum[]> {
    const all = await this.json<ImmichAlbum[]>("/albums");
    const more = shared ? await this.json<ImmichAlbum[]>("/albums?shared=true") : [];
    if (!Array.isArray(all) || !Array.isArray(more)) throw new SourceError("unsupported");
    return [...new Map([...all, ...more].filter((a) => typeof a?.id === "string" && UUID_RE.test(a.id)).map((a) => [a.id, { ...a, albumName: typeof a.albumName === "string" ? a.albumName : "", description: typeof a.description === "string" ? a.description : "", albumUsers: Array.isArray(a.albumUsers) ? a.albumUsers : [] }])).values()];
  }

  async tags(): Promise<{ id: string; value: string }[]> {
    const all = await this.json<{ id: string; value: string }[]>("/tags");
    return Array.isArray(all) ? all.filter((t) => typeof t?.id === "string" && UUID_RE.test(t.id) && typeof t.value === "string") : [];
  }

  /** People with a name, as far as they are not hidden there. */
  async people(page: number): Promise<{ people: { id: string; name: string }[]; more: boolean }> {
    const r = await this.json<{ people?: { id: string; name: string | null; isHidden: boolean }[]; hasNextPage?: boolean }>(`/people?withHidden=false&size=500&page=${page}`);
    return { people: (r?.people ?? []).filter((p) => typeof p?.id === "string" && UUID_RE.test(p.id) && typeof p.name === "string" && p.name && !p.isHidden).map((p) => ({ id: p.id, name: p.name! })), more: r?.hasNextPage === true };
  }

  /** A file's bytes from `offset`, at most `length` of them. */
  async original(id: string, offset = 0, length?: number): Promise<Response> {
    const ranged = offset > 0 || length !== undefined;
    const res = await this.call(`/assets/${encodeURIComponent(id)}/original`, { headers: { accept: "*/*", ...(ranged ? { range: `bytes=${offset}-${length === undefined ? "" : offset + length - 1}` } : {}) } });
    // One that sends the whole file from its start would put wrong bytes in the middle.
    if (ranged && res.status !== 206 && offset > 0) {
      await res.body?.cancel().catch(() => undefined);
      throw new SourceError("unsupported", res.status);
    }
    return res;
  }
}
