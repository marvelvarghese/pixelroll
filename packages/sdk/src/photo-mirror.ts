import type { PhotoAlbum, PhotoAsset, PhotoChange, PhotosLibrary, PhotoTag } from "@saas/contracts/photos";

import type { PhotoLibraryClient } from "./photo-library.js";
import type { PhotosClient } from "./photos.js";
import type { AlbumsClient, PartnersClient } from "./photo-sharing.js";

/** The clients a mirror reads with: a `PixelRoll` has them all. */
export interface MirrorSource {
  photos: PhotosClient;
  photoLibrary: PhotoLibraryClient;
  albums: AlbumsClient;
  partners: PartnersClient;
}

/**
 * A copy of everything a person sees, kept up to date by the change feed: the
 * state behind an app that works offline or has several windows open.
 *
 * `sync()` reads all of it the first time, and after that only what changed.
 * It can be stopped at any point and called again: each change says how a
 * thing is now, so one that is applied twice does no harm.
 */
export class PhotoMirror {
  readonly assets = new Map<string, PhotoAsset>();
  readonly albums = new Map<string, PhotoAlbum>();
  /** Album id → the photos it shows. */
  readonly albumAssets = new Map<string, Set<string>>();
  readonly tags = new Map<string, PhotoTag>();
  readonly libraries = new Set<string>();
  /** People whose photos this person sees. */
  readonly partners = new Set<string>();
  /** How far the feed has been read; null before the first `sync`. */
  cursor: string | null = null;

  constructor(
    private readonly source: MirrorSource,
    private readonly orgId: string,
    private readonly userId: string,
  ) {}

  /** The photos an album shows, newest first or as its owner chose. */
  photosIn(albumId: string): PhotoAsset[] {
    const shown = [...(this.albumAssets.get(albumId) ?? [])].map((id) => this.assets.get(id)).filter((a) => a !== undefined);
    const way = this.albums.get(albumId)?.order === "asc" ? 1 : -1;
    return shown.sort((a, b) => way * (a.takenAt < b.takenAt ? -1 : a.takenAt > b.takenAt ? 1 : a.id < b.id ? -1 : 1));
  }

  /** Brings the copy up to now; gives the changes it applied, in order. */
  async sync(): Promise<PhotoChange[]> {
    if (this.cursor === null) await this.readAll();
    const applied: PhotoChange[] = [];
    for (let more = true; more; ) {
      const page = await this.source.photoLibrary.changes(this.orgId, { since: this.cursor! });
      if (page.reset) {
        await this.readAll();
        continue;
      }
      for (const c of page.changes) await this.apply(c);
      applied.push(...page.changes);
      this.settle();
      this.cursor = page.cursor;
      more = page.more;
    }
    return applied;
  }

  /** The cursor is taken first: what changes while this reads is in the feed after it. */
  private async readAll(): Promise<void> {
    const { cursor } = await this.source.photoLibrary.changes(this.orgId, { since: "now" });
    for (const m of [this.assets, this.albums, this.albumAssets, this.tags, this.libraries, this.partners]) m.clear();
    const [{ libraries }, albums, partners, tags] = await Promise.all([this.source.photos.current(this.orgId), this.source.albums.list(this.orgId), this.source.partners.list(this.orgId), this.source.photoLibrary.tags(this.orgId)]);
    for (const l of libraries as PhotosLibrary[]) await this.readLibrary(l.id);
    for (const a of albums) await this.readAlbum(a);
    for (const p of partners.sharedBy) await this.readPartner(p.userId);
    for (const t of tags) this.tags.set(t.id, t);
    this.cursor = cursor;
  }

  private async readLibrary(id: string): Promise<void> {
    this.libraries.add(id);
    // Each kind of photo that is kept apart, and the trash.
    await this.readParts(id, [{ visibility: "timeline" }, { visibility: "archive" }, { visibility: "locked" }, { trashed: true }]);
  }

  /** Another role in a library: its trash is for those who may change it, and for everyone their own part. */
  private async readTrash(id: string): Promise<void> {
    for (const a of this.assets.values()) if (a.libraryId === id && a.trashedAt !== null) this.assets.delete(a.id);
    await this.readParts(id, [{ trashed: true }]);
  }

  private async readParts(id: string, parts: ({ visibility: "timeline" | "archive" | "locked" } | { trashed: true })[]): Promise<void> {
    for (const part of parts) {
      for (let cursor: string | undefined, more = true; more; ) {
        const page = await this.source.photoLibrary.search(this.orgId, { libraryId: id, limit: 500, ...part, ...(cursor ? { cursor } : {}) });
        for (const a of page.data) this.assets.set(a.id, a);
        cursor = page.meta.cursor ?? undefined;
        more = cursor !== undefined;
      }
    }
  }

  private async readAlbum(album: PhotoAlbum): Promise<void> {
    const ids = new Set<string>();
    for (let cursor: string | undefined, more = true; more; ) {
      const page = await this.source.albums.assets(this.orgId, album.id, cursor);
      for (const a of page.data) {
        ids.add(a.id);
        this.assets.set(a.id, a);
      }
      cursor = page.meta.cursor ?? undefined;
      more = cursor !== undefined;
    }
    this.albums.set(album.id, album);
    this.albumAssets.set(album.id, ids);
  }

  private async readPartner(userId: string): Promise<void> {
    this.partners.add(userId);
    for (const month of await this.source.photos.timeline(this.orgId, { ownerId: userId })) {
      for (let cursor: string | undefined, more = true; more; ) {
        const page = await this.source.photos.timelineBucket(this.orgId, month.bucket, { ownerId: userId }, cursor);
        for (const a of page.data) this.assets.set(a.id, a);
        cursor = page.meta.cursor ?? undefined;
        more = cursor !== undefined;
      }
    }
  }

  private async apply(c: PhotoChange): Promise<void> {
    switch (c.kind) {
      case "asset":
        // The moving half of a live photo is not a photo of its own.
        if (c.op === "upsert" && c.asset.visibility !== "hidden") this.assets.set(c.id, c.asset);
        else this.assets.delete(c.id);
        break;
      case "album":
        if (c.op === "delete") {
          this.albums.delete(c.id);
          this.albumAssets.delete(c.id);
        } else if (this.albums.has(c.id)) this.albums.set(c.id, c.album);
        else await this.unlessGone(() => this.readAlbum(c.album));
        break;
      case "album_asset":
        if (c.op === "upsert") {
          this.albumAssets.get(c.albumId)?.add(c.assetId);
          this.assets.set(c.assetId, c.asset);
        } else this.albumAssets.get(c.albumId)?.delete(c.assetId);
        break;
      case "library":
        if (c.op === "delete") {
          this.libraries.delete(c.id);
          // One still seen in an album no longer says what only the library's people see.
          for (const a of this.assets.values()) if (a.libraryId === c.id && a.ownerId !== this.userId) this.assets.set(a.id, { ...a, favourite: false, stack: null });
        } else await this.unlessGone(() => (this.libraries.has(c.id) ? this.readTrash(c.id) : this.readLibrary(c.id)));
        break;
      case "partner":
        if (c.sharedWithId !== this.userId) break;
        if (c.op === "delete") this.partners.delete(c.sharerId);
        else if (!this.partners.has(c.sharerId)) await this.unlessGone(() => this.readPartner(c.sharerId));
        break;
      case "tag":
        if (c.op === "upsert") this.tags.set(c.id, c.tag);
        else this.tags.delete(c.id);
        break;
    }
  }

  /** What was taken back again while it was being read: a later change says so. */
  private async unlessGone(read: () => Promise<void>): Promise<void> {
    try {
      await read();
    } catch (err) {
      const status = (err as { status?: unknown }).status;
      if (status !== 400 && status !== 403 && status !== 404) throw err;
    }
  }

  /** Lets go of photos that no list shows this person any more. */
  private settle(): void {
    const inAlbums = new Set([...this.albumAssets.values()].flatMap((s) => [...s]));
    for (const a of this.assets.values()) {
      const theirs = this.libraries.has(a.libraryId) || inAlbums.has(a.id);
      const partners = this.partners.has(a.ownerId) && a.visibility === "timeline" && a.trashedAt === null;
      if (!theirs && !partners) this.assets.delete(a.id);
    }
  }
}
