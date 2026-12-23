import type { AlbumMember, PhotoActivity, PhotoAlbum, PhotoAsset, PhotoPartners, SharedAsset, SharedLink, SharedPart, SharedTickets, SharedView } from "@saas/contracts/photos";

import type { RequestOptions, Transport } from "./transport.js";

const enc = encodeURIComponent;

export interface AlbumInput {
  name?: string;
  description?: string;
  coverAssetId?: string | null;
  /** Likes and comments. */
  activity?: boolean;
  order?: "asc" | "desc";
}

/** Albums, who they are shared with, and what is said about them. */
export class AlbumsClient {
  constructor(private readonly transport: Transport) {}

  private base(orgId: string, albumId?: string): string {
    return `/v1/organizations/${enc(orgId)}/photos/albums${albumId ? `/${enc(albumId)}` : ""}`;
  }

  /** Albums this person owns or is in; with an asset, only those it is in. */
  list(orgId: string, filter: { assetId?: string } = {}, opts: RequestOptions = {}): Promise<PhotoAlbum[]> {
    return this.transport.request({ method: "GET", path: this.base(orgId), query: { asset: filter.assetId } }, opts);
  }

  get(orgId: string, albumId: string, opts: RequestOptions = {}): Promise<PhotoAlbum> {
    return this.transport.request({ method: "GET", path: this.base(orgId, albumId) }, opts);
  }

  create(orgId: string, input: { name: string; description?: string; assetIds?: string[] }, opts: RequestOptions = {}): Promise<PhotoAlbum> {
    return this.transport.request({ method: "POST", path: this.base(orgId), body: input }, opts);
  }

  update(orgId: string, albumId: string, patch: AlbumInput, opts: RequestOptions = {}): Promise<PhotoAlbum> {
    return this.transport.request({ method: "PATCH", path: this.base(orgId, albumId), body: patch }, opts);
  }

  /** Deletes the album and its links; its photos stay. */
  remove(orgId: string, albumId: string, opts: RequestOptions = {}): Promise<{ id: string; deleted: true }> {
    return this.transport.request({ method: "DELETE", path: this.base(orgId, albumId) }, opts);
  }

  /** A page of its photos, in the album's order. */
  assets(orgId: string, albumId: string, cursor?: string, opts: RequestOptions = {}) {
    return this.transport.requestWithEnvelope<PhotoAsset[]>({ method: "GET", path: `${this.base(orgId, albumId)}/assets`, query: { cursor } }, opts);
  }

  /** Adds photos this person may share; `refused` lists the others. */
  addAssets(orgId: string, albumId: string, assetIds: string[], opts: RequestOptions = {}): Promise<{ added: string[]; refused: string[] }> {
    return this.transport.request({ method: "POST", path: `${this.base(orgId, albumId)}/assets`, body: { assetIds } }, opts);
  }

  removeAssets(orgId: string, albumId: string, assetIds: string[], opts: RequestOptions = {}): Promise<{ removed: string[] }> {
    return this.transport.request({ method: "POST", path: `${this.base(orgId, albumId)}/assets:remove`, body: { assetIds } }, opts);
  }

  /** Shares it with someone in the workspace, or changes their role. */
  setMember(orgId: string, albumId: string, userId: string, role: "editor" | "viewer", opts: RequestOptions = {}): Promise<AlbumMember> {
    return this.transport.request({ method: "PUT", path: `${this.base(orgId, albumId)}/members/${enc(userId)}`, body: { role } }, opts);
  }

  /** Stops sharing with someone; with one's own id, leaves the album. */
  removeMember(orgId: string, albumId: string, userId: string, opts: RequestOptions = {}): Promise<{ userId: string; removed: true }> {
    return this.transport.request({ method: "DELETE", path: `${this.base(orgId, albumId)}/members/${enc(userId)}` }, opts);
  }

  /** Likes and comments, oldest first. */
  activities(orgId: string, albumId: string, filter: { assetId?: string; kind?: "like" | "comment"; cursor?: string } = {}, opts: RequestOptions = {}) {
    return this.transport.requestWithEnvelope<PhotoActivity[]>({ method: "GET", path: `${this.base(orgId, albumId)}/activities`, query: { asset: filter.assetId, kind: filter.kind, cursor: filter.cursor } }, opts);
  }

  activityCounts(orgId: string, albumId: string, assetId?: string, opts: RequestOptions = {}): Promise<{ likes: number; comments: number }> {
    return this.transport.request({ method: "GET", path: `${this.base(orgId, albumId)}/activities:count`, query: { asset: assetId } }, opts);
  }

  comment(orgId: string, albumId: string, text: string, assetId?: string, opts: RequestOptions = {}): Promise<PhotoActivity> {
    return this.transport.request({ method: "POST", path: `${this.base(orgId, albumId)}/activities`, body: { kind: "comment", text, assetId } }, opts);
  }

  like(orgId: string, albumId: string, assetId?: string, opts: RequestOptions = {}): Promise<PhotoActivity> {
    return this.transport.request({ method: "POST", path: `${this.base(orgId, albumId)}/activities`, body: { kind: "like", assetId } }, opts);
  }

  removeActivity(orgId: string, albumId: string, activityId: string, opts: RequestOptions = {}): Promise<{ id: string; deleted: true }> {
    return this.transport.request({ method: "DELETE", path: `${this.base(orgId, albumId)}/activities/${enc(activityId)}` }, opts);
  }
}

/** Partners: people who see each other's timeline. */
export class PartnersClient {
  constructor(private readonly transport: Transport) {}

  private base(orgId: string): string {
    return `/v1/organizations/${enc(orgId)}/photos/partners`;
  }

  list(orgId: string, opts: RequestOptions = {}): Promise<PhotoPartners> {
    return this.transport.request({ method: "GET", path: this.base(orgId) }, opts);
  }

  /** Shares my timeline with someone. */
  add(orgId: string, userId: string, opts: RequestOptions = {}): Promise<{ userId: string; since: string }> {
    return this.transport.request({ method: "PUT", path: `${this.base(orgId)}/${enc(userId)}` }, opts);
  }

  remove(orgId: string, userId: string, opts: RequestOptions = {}): Promise<{ userId: string; removed: true }> {
    return this.transport.request({ method: "DELETE", path: `${this.base(orgId)}/${enc(userId)}` }, opts);
  }

  /** Whether the photos someone shares with me are among my own. */
  setInTimeline(orgId: string, userId: string, inTimeline: boolean, opts: RequestOptions = {}): Promise<{ userId: string; inTimeline: boolean }> {
    return this.transport.request({ method: "PATCH", path: `${this.base(orgId)}/${enc(userId)}`, body: { inTimeline } }, opts);
  }
}

export interface SharedLinkInput {
  description?: string | null;
  /** 4 to 200 characters; null for none. */
  password?: string | null;
  /** ISO time; null for never. */
  expiresAt?: string | null;
  allowUpload?: boolean;
  /** Needs `showMetadata`: a downloaded file says where and when it was taken. Off unless asked for. */
  allowDownload?: boolean;
  showMetadata?: boolean;
}

const withPass = (pass: string | undefined, opts: RequestOptions): RequestOptions => (pass ? { ...opts, headers: { ...opts.headers, "x-share-pass": pass } } : opts);

/** Shared links: for the person who makes them, and for a visitor with a key, who need not be signed in. */
export class SharedLinksClient {
  constructor(private readonly transport: Transport) {}

  private base(orgId: string): string {
    return `/v1/organizations/${enc(orgId)}/photos/shared-links`;
  }

  list(orgId: string, filter: { albumId?: string } = {}, opts: RequestOptions = {}): Promise<SharedLink[]> {
    return this.transport.request({ method: "GET", path: this.base(orgId), query: { album: filter.albumId } }, opts);
  }

  /** The answer has the link's `key`; no later one does. */
  create(orgId: string, input: SharedLinkInput & ({ albumId: string } | { assetIds: string[] }), opts: RequestOptions = {}): Promise<SharedLink & { key: string }> {
    return this.transport.request({ method: "POST", path: this.base(orgId), body: input }, opts);
  }

  get(orgId: string, linkId: string, opts: RequestOptions = {}): Promise<SharedLink> {
    return this.transport.request({ method: "GET", path: `${this.base(orgId)}/${enc(linkId)}` }, opts);
  }

  update(orgId: string, linkId: string, patch: SharedLinkInput, opts: RequestOptions = {}): Promise<SharedLink> {
    return this.transport.request({ method: "PATCH", path: `${this.base(orgId)}/${enc(linkId)}`, body: patch }, opts);
  }

  /** A new key; the old one stops working. */
  renew(orgId: string, linkId: string, opts: RequestOptions = {}): Promise<SharedLink & { key: string }> {
    return this.transport.request({ method: "POST", path: `${this.base(orgId)}/${enc(linkId)}:renew` }, opts);
  }

  remove(orgId: string, linkId: string, opts: RequestOptions = {}): Promise<{ id: string; deleted: true }> {
    return this.transport.request({ method: "DELETE", path: `${this.base(orgId)}/${enc(linkId)}` }, opts);
  }

  private visit(key: string): string {
    return `/v1/public/photos/shares/${enc(key)}`;
  }

  /** What a visitor sees first. `share_password_required` (401) means `unlock` comes before it. */
  open(key: string, pass?: string, opts: RequestOptions = {}): Promise<SharedView> {
    return this.transport.request({ method: "GET", path: this.visit(key) }, withPass(pass, opts));
  }

  /** The password for a pass, good for twelve hours. */
  unlock(key: string, password: string, opts: RequestOptions = {}): Promise<{ pass: string; expiresAt: string }> {
    return this.transport.request({ method: "POST", path: `${this.visit(key)}:unlock`, body: { password } }, opts);
  }

  openAssets(key: string, page: { cursor?: string; pass?: string } = {}, opts: RequestOptions = {}) {
    return this.transport.requestWithEnvelope<SharedAsset[]>({ method: "GET", path: `${this.visit(key)}/assets`, query: { cursor: page.cursor } }, withPass(page.pass, opts));
  }

  /**
   * Tickets for files a browser fetches by address alone, a `<video>` or a
   * download: the pass must not stand in an address. Ask when the file is about
   * to be used, and again when an address stops working (its `error` event) or
   * at `expiresAt`. A link without a password needs none, and says null.
   */
  tickets(key: string, want: { files?: { assetId: string; part: SharedPart }[]; archives?: number[] }, pass?: string, opts: RequestOptions = {}): Promise<SharedTickets> {
    return this.transport.request({ method: "POST", path: `${this.visit(key)}:tickets`, body: want }, withPass(pass, opts));
  }

  /** The path of a shared photo's file, under the API's address. Where the link has a password: with its pass in the `x-share-pass` header, or with a ticket for this very part. */
  filePath(key: string, assetId: string, part: SharedPart, ticket?: string | null): string {
    return `${this.visit(key)}/assets/${enc(assetId)}/${part}${ticket ? `?ticket=${enc(ticket)}` : ""}`;
  }

  /** What the link's photos fill as ZIP files, where it allows downloads. */
  archives(key: string, pass?: string, opts: RequestOptions = {}): Promise<{ count: number; sizeBytes: number }[]> {
    return this.transport.request({ method: "GET", path: `${this.visit(key)}/archives` }, withPass(pass, opts));
  }

  /** The path of one of them, from 1, for a download link under the API's address; with a ticket for it where the link has a password. */
  archivePath(key: string, n: number, ticket?: string | null): string {
    return `${this.visit(key)}/archives/${n}${ticket ? `?ticket=${enc(ticket)}` : ""}`;
  }

  /** A visitor's photo, where the link takes them. */
  async contribute(key: string, file: Blob, meta: { filename?: string; takenAt?: string; pass?: string } = {}): Promise<{ accepted: true }> {
    const headers: Record<string, string> = { "content-type": file.type || "application/octet-stream" };
    if (meta.filename) headers["x-pixelroll-filename"] = enc(meta.filename);
    if (meta.takenAt) headers["x-pixelroll-taken-at"] = meta.takenAt;
    if (meta.pass) headers["x-share-pass"] = meta.pass;
    const res = await this.transport.raw("POST", `${this.visit(key)}/assets`, { body: file, headers });
    return ((await res.json()) as { data: { accepted: true } }).data;
  }
}
