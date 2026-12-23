import { cut } from "./zip-read.js";
import { SourceError } from "./job.js";

// Google's Photos Picker API (PXM-5): a person chooses photos in Google Photos
// itself, and only those can be read. Written from its documentation of
// December 2026; no client was registered to try it with.

export interface PickerSession {
  id: string;
  pickerUri: string;
  mediaItemsSet: boolean;
  /** How often to look, and for how long. */
  everyMs: number;
  untilMs: number;
}

export interface PickedItem {
  id: string;
  createTime?: string;
  type?: string;
  mediaFile?: { baseUrl?: string; mimeType?: string; filename?: string; mediaFileMetadata?: { videoMetadata?: { processingStatus?: string } } };
}

const API = "https://photospicker.googleapis.com/v1";
const ANSWER_MS = 60_000;
const HOPS = 3;
const SESSION_RE = /^[\w.~-]{1,512}$/;

/** "3.5s" in ms. */
const duration = (v: unknown, or: number): number => {
  const m = typeof v === "string" ? v.match(/^(\d+(?:\.\d+)?)s$/) : null;
  return m ? Number(m[1]) * 1000 : or;
};

/** The person's sign-in is sent along, so only to Google's own file servers. */
function fileServer(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && !u.port && !u.username && u.hostname.endsWith(".googleusercontent.com");
  } catch {
    return false;
  }
}

export class PickerClient {
  constructor(private readonly token: string) {}

  private async send(url: string, init: { method?: string; body?: string; headers?: Record<string, string> } = {}): Promise<Response> {
    const slow = new AbortController();
    const timer = setTimeout(() => slow.abort(), ANSWER_MS);
    try {
      return await fetch(url, { ...init, redirect: "manual", signal: slow.signal, headers: { authorization: `Bearer ${this.token}`, ...init.headers } });
    } catch {
      throw new SourceError("unavailable");
    } finally {
      clearTimeout(timer);
    }
  }

  private async refuse(res: Response): Promise<never> {
    await res.body?.cancel().catch(() => undefined);
    const { status } = res;
    if (status === 401) throw new SourceError("refused", status);
    // A session that has ended is not there, or not allowed any more.
    if (status === 403 || status === 404 || status === 400) throw new SourceError("not_found", status);
    throw new SourceError(status >= 500 || status === 429 || status === 408 ? "unavailable" : "unsupported", status);
  }

  private async json(path: string, init: { method?: string; body?: string } = {}): Promise<Record<string, unknown>> {
    const res = await this.send(`${API}${path}`, { ...init, ...(init.body ? { headers: { "content-type": "application/json" } } : {}) });
    if (!res.ok) return this.refuse(res);
    const b = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!b || typeof b !== "object") throw new SourceError("unsupported");
    return b;
  }

  private sessionOf(s: Record<string, unknown>): PickerSession {
    const polling = (s.pollingConfig ?? {}) as Record<string, unknown>;
    if (typeof s.id !== "string" || !SESSION_RE.test(s.id)) throw new SourceError("unsupported");
    return { id: s.id, pickerUri: typeof s.pickerUri === "string" && s.pickerUri.startsWith("https://") ? s.pickerUri : "", mediaItemsSet: s.mediaItemsSet === true, everyMs: duration(polling.pollInterval, 5_000), untilMs: duration(polling.timeoutIn, 30 * 60_000) };
  }

  async create(): Promise<PickerSession> {
    const s = this.sessionOf(await this.json("/sessions", { method: "POST", body: "{}" }));
    if (!s.pickerUri) throw new SourceError("unsupported");
    return s;
  }

  async session(id: string): Promise<PickerSession> {
    return this.sessionOf(await this.json(`/sessions/${encodeURIComponent(id)}`));
  }

  /** Google asks for it: a person can have only so many. */
  async end(id: string): Promise<void> {
    const res = await this.send(`${API}/sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
    await res.body?.cancel().catch(() => undefined);
  }

  async items(sessionId: string, pageToken: string | null): Promise<{ items: PickedItem[]; next: string | null }> {
    const q = new URLSearchParams({ sessionId, pageSize: "100", ...(pageToken ? { pageToken } : {}) });
    const r = await this.json(`/mediaItems?${q.toString()}`);
    const items = Array.isArray(r.mediaItems) ? (r.mediaItems as PickedItem[]) : [];
    return { items: items.filter((i) => typeof i?.id === "string" && i.id.length > 0 && i.id.length <= 500), next: typeof r.nextPageToken === "string" && r.nextPageToken ? r.nextPageToken : null };
  }

  /** A picked file from `offset`: a photo as it was, but for its place, and a video as Google converts it. */
  async file(item: PickedItem, offset: number, length?: number): Promise<Response> {
    let url = `${item.mediaFile?.baseUrl ?? ""}=${item.type === "VIDEO" ? "dv" : "d"}`;
    const ranged = offset > 0 || length !== undefined;
    for (let hop = 0; hop <= HOPS; hop++) {
      if (!fileServer(url)) throw new SourceError("unsupported");
      const res = await this.send(url, ranged ? { headers: { range: `bytes=${offset}-${length === undefined ? "" : offset + length - 1}` } } : {});
      if (res.status >= 300 && res.status < 400) {
        await res.body?.cancel().catch(() => undefined);
        url = new URL(res.headers.get("location") ?? "", url).toString();
        continue;
      }
      if (!res.ok) return this.refuse(res);
      if (offset === 0 || res.status === 206 || !res.body) return res;
      // It sent all of it: what is here already goes by.
      return new Response(res.body.pipeThrough(cut(offset, length ?? Number.MAX_SAFE_INTEGER, false)));
    }
    throw new SourceError("unsupported");
  }
}
