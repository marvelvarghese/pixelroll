import type {
  AssetUpdate, DownloadPlan, EditedPhoto, FolderView, LockedFiles, MapCluster, MapMarker, PhotoAsset, PhotoChanges, PhotoCleanup, PhotoMemory, PhotoPlace, PhotoSearch, PhotosStats, PhotoStack, PhotoTag, PhotoTrip, PhotoTripDetail, SavedPhotoEdit, UploadedAsset,
} from "@saas/contracts/photos";

import type { RequestOptions, Transport } from "./transport.js";

const enc = encodeURIComponent;

/** What a change to many photos did: the ones that are not this person's to change are refused. */
export interface Changed {
  changed: string[];
  refused: string[];
  /** After deleting for good: files under Object Lock, which go when they may. */
  filesLocked?: LockedFiles;
  /** Of `deleteForever`: files that were on the person's storage before they were photos, and stay there. */
  filesLeft?: number;
}

/**
 * The photo's own files stay for some days in the trash folder of each storage
 * they are on. With `deleteFilesNow` PixelRoll deletes them there as soon as
 * each storage answers. A service's own bin, or a bucket's old versions, are its
 * owner's to empty (`DeletePhotosInput` in the contracts).
 */
export interface DeleteFilesOptions {
  deleteFilesNow?: boolean;
}

export interface MapQuery {
  /** West, south, east, north, in degrees. West is greater than east across the date line. */
  box?: [number, number, number, number];
  /** ISO times. */
  from?: string;
  before?: string;
  favourite?: boolean;
}

const mapQuery = (q: MapQuery) => ({ box: q.box?.join(","), from: q.from, before: q.before, favourite: q.favourite === undefined ? undefined : String(q.favourite) });

/** What a person does with their photos: tags, stacks, memories, search, the map, the trash and downloads. */
export class PhotoLibraryClient {
  constructor(private readonly transport: Transport) {}

  private at(orgId: string, rest: string): string {
    return `/v1/organizations/${enc(orgId)}/photos/${rest}`;
  }

  /** Favourite, archive or lock photos (up to 500), or correct when, where and what they are (up to 100). */
  update(orgId: string, assetIds: string[], change: AssetUpdate, opts: RequestOptions = {}): Promise<{ assets: PhotoAsset[]; refused: string[] }> {
    return this.transport.request({ method: "POST", path: this.at(orgId, "assets:update"), body: { assetIds, ...change } }, opts);
  }

  /** Another file in a photo's place, say one edited elsewhere; its albums and tags stay. `deleteFilesNow` is for the old file. */
  async replace(orgId: string, assetId: string, file: Blob, filename?: string, input: DeleteFilesOptions = {}): Promise<UploadedAsset> {
    const headers: Record<string, string> = { "content-type": file.type || "application/octet-stream" };
    if (filename) headers["x-pixelroll-filename"] = enc(filename);
    const res = await this.transport.raw("PUT", this.at(orgId, `assets/${enc(assetId)}/original${input.deleteFilesNow ? "?deleteFilesNow=true" : ""}`), { body: file, headers });
    return ((await res.json()) as { data: UploadedAsset }).data;
  }

  /** What was done to a photo's picture; null for one that was not edited. */
  savedEdit(orgId: string, assetId: string, opts: RequestOptions = {}): Promise<SavedPhotoEdit | null> {
    return this.transport.request({ method: "GET", path: this.at(orgId, `assets/${enc(assetId)}/edit`) }, opts);
  }

  /** Keeps an edit (`writePhotoEdit`) and the picture made with it, beside the original. `revision`: of the edit it goes on from, 0 for none; `conflict` when there is another by now. */
  async saveEdit(orgId: string, assetId: string, edit: Record<string, unknown>, picture: Blob, revision: number, opts: Pick<RequestOptions, "signal"> = {}): Promise<EditedPhoto> {
    const bytes = new TextEncoder().encode(JSON.stringify(edit));
    const headers = {
      "content-type": picture.type || "image/jpeg", "x-pixelroll-edit-revision": String(revision),
      "x-pixelroll-edit": btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join("")).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""),
    };
    const res = await this.transport.raw("PUT", this.at(orgId, `assets/${enc(assetId)}/edit`), { body: picture, headers, ...(opts.signal ? { signal: opts.signal } : {}) });
    return ((await res.json()) as { data: EditedPhoto }).data;
  }

  /** Back to the original. The picture that was made goes. */
  undoEdit(orgId: string, assetId: string, revision: number, opts: RequestOptions = {}): Promise<EditedPhoto> {
    return this.transport.request({ method: "DELETE", path: this.at(orgId, `assets/${enc(assetId)}/edit`), query: { revision } }, opts);
  }

  search(orgId: string, filter: PhotoSearch = {}, opts: RequestOptions = {}) {
    return this.transport.requestWithEnvelope<PhotoAsset[]>({ method: "POST", path: this.at(orgId, "search"), body: filter }, opts);
  }

  /** The values a field has, the most common first. */
  suggestions(orgId: string, field: "make" | "model" | "lensModel" | "city" | "state" | "country", prefix?: string, opts: RequestOptions = {}): Promise<{ value: string; count: number; label?: string }[]> {
    return this.transport.request({ method: "GET", path: this.at(orgId, "search/suggestions"), query: { field, prefix } }, opts);
  }

  statistics(orgId: string, opts: RequestOptions = {}): Promise<PhotosStats> {
    return this.transport.request({ method: "GET", path: this.at(orgId, "statistics") }, opts);
  }

  markers(orgId: string, query: MapQuery = {}, opts: RequestOptions = {}): Promise<MapMarker[]> {
    return this.transport.request({ method: "GET", path: this.at(orgId, "map/markers"), query: mapQuery(query) }, opts);
  }

  /** The same photos gathered for a zoom from 0 (the world) to 20 (a house). */
  clusters(orgId: string, zoom: number, query: MapQuery = {}, opts: RequestOptions = {}): Promise<MapCluster[]> {
    return this.transport.request({ method: "GET", path: this.at(orgId, "map/clusters"), query: { ...mapQuery(query), zoom } }, opts);
  }

  /** Countries, or the towns of one ("NP"). */
  places(orgId: string, country?: string, opts: RequestOptions = {}): Promise<PhotoPlace[]> {
    return this.transport.request({ method: "GET", path: this.at(orgId, "places"), query: { country } }, opts);
  }

  /** What is in a folder of a library: its folders, and a page of its photos. */
  folder(orgId: string, libraryId: string, path = "", cursor?: string, opts: RequestOptions = {}) {
    return this.transport.requestWithEnvelope<FolderView>({ method: "GET", path: this.at(orgId, `libraries/${enc(libraryId)}/folders`), query: { path, cursor } }, opts);
  }

  tags(orgId: string, opts: RequestOptions = {}): Promise<PhotoTag[]> {
    return this.transport.request({ method: "GET", path: this.at(orgId, "tags") }, opts);
  }

  /** Makes a tag, or gives the one with that name. "Places/Nepal" is under "Places". */
  createTag(orgId: string, input: { name: string; color?: string | null }, opts: RequestOptions = {}): Promise<PhotoTag> {
    return this.transport.request({ method: "POST", path: this.at(orgId, "tags"), body: input }, opts);
  }

  updateTag(orgId: string, tagId: string, patch: { name?: string; color?: string | null }, opts: RequestOptions = {}): Promise<PhotoTag> {
    return this.transport.request({ method: "PATCH", path: this.at(orgId, `tags/${enc(tagId)}`), body: patch }, opts);
  }

  /** Deletes a tag and those under it; photos stay. */
  deleteTag(orgId: string, tagId: string, opts: RequestOptions = {}): Promise<{ id: string; deleted: string[] }> {
    return this.transport.request({ method: "DELETE", path: this.at(orgId, `tags/${enc(tagId)}`) }, opts);
  }

  assignTags(orgId: string, tagIds: string[], assetIds: string[], opts: RequestOptions = {}): Promise<Changed> {
    return this.transport.request({ method: "POST", path: this.at(orgId, "tags:assign"), body: { tagIds, assetIds } }, opts);
  }

  unassignTags(orgId: string, tagIds: string[], assetIds: string[], opts: RequestOptions = {}): Promise<Changed> {
    return this.transport.request({ method: "POST", path: this.at(orgId, "tags:unassign"), body: { tagIds, assetIds } }, opts);
  }

  stacks(orgId: string, opts: RequestOptions = {}): Promise<PhotoStack[]> {
    return this.transport.request({ method: "GET", path: this.at(orgId, "stacks") }, opts);
  }

  stack(orgId: string, stackId: string, opts: RequestOptions = {}): Promise<PhotoStack> {
    return this.transport.request({ method: "GET", path: this.at(orgId, `stacks/${enc(stackId)}`) }, opts);
  }

  /** Shows photos as one; the first stands for them unless another is named. */
  createStack(orgId: string, assetIds: string[], primaryAssetId?: string, opts: RequestOptions = {}): Promise<PhotoStack> {
    return this.transport.request({ method: "POST", path: this.at(orgId, "stacks"), body: { assetIds, primaryAssetId } }, opts);
  }

  setPrimary(orgId: string, stackId: string, primaryAssetId: string, opts: RequestOptions = {}): Promise<PhotoStack> {
    return this.transport.request({ method: "PATCH", path: this.at(orgId, `stacks/${enc(stackId)}`), body: { primaryAssetId } }, opts);
  }

  /** Ends a stack; its photos stay. */
  deleteStack(orgId: string, stackId: string, opts: RequestOptions = {}): Promise<{ id: string; deleted: true }> {
    return this.transport.request({ method: "DELETE", path: this.at(orgId, `stacks/${enc(stackId)}`) }, opts);
  }

  unstack(orgId: string, assetIds: string[], opts: RequestOptions = {}): Promise<{ removed: string[] }> {
    return this.transport.request({ method: "POST", path: this.at(orgId, "stacks:remove"), body: { assetIds } }, opts);
  }

  /** This day in years past. `date` is the reader's own today, "YYYY-MM-DD". */
  memories(orgId: string, date?: string, opts: RequestOptions = {}): Promise<PhotoMemory[]> {
    return this.transport.request({ method: "GET", path: this.at(orgId, "memories"), query: { date } }, opts);
  }

  savedMemories(orgId: string, opts: RequestOptions = {}): Promise<PhotoMemory[]> {
    return this.transport.request({ method: "GET", path: this.at(orgId, "memories:saved") }, opts);
  }

  updateMemory(orgId: string, day: string, patch: { saved?: boolean; hidden?: boolean; seen?: boolean }, opts: RequestOptions = {}): Promise<{ day: string; saved: boolean; hidden: boolean; seen: boolean }> {
    return this.transport.request({ method: "PATCH", path: this.at(orgId, `memories/${enc(day)}`), body: patch }, opts);
  }

  /** What can go of the person's own photos: the same file twice, and old screenshots. */
  cleanup(orgId: string, opts: RequestOptions = {}): Promise<PhotoCleanup> {
    return this.transport.request({ method: "GET", path: this.at(orgId, "cleanup") }, opts);
  }

  /** These stay, and are not asked about again; or, with false, they are. */
  keep(orgId: string, assetIds: string[], keep = true, opts: RequestOptions = {}): Promise<Changed> {
    return this.transport.request({ method: "POST", path: this.at(orgId, "cleanup:keep"), body: { assetIds, keep } }, opts);
  }

  /** Journeys nobody has answered for yet, the newest first. */
  trips(orgId: string, opts: RequestOptions = {}): Promise<PhotoTrip[]> {
    return this.transport.request({ method: "GET", path: this.at(orgId, "trips") }, opts);
  }

  trip(orgId: string, firstDay: string, lastDay: string, opts: RequestOptions = {}): Promise<PhotoTripDetail> {
    return this.transport.request({ method: "GET", path: this.at(orgId, `trips/${enc(firstDay)}/${enc(lastDay)}`) }, opts);
  }

  /** It is an album now, or there is to be none: it is not offered again. With false it is. */
  answerTrip(orgId: string, firstDay: string, lastDay: string, answered = true, opts: RequestOptions = {}): Promise<{ firstDay: string; lastDay: string; answered: boolean }> {
    return this.transport.request({ method: "POST", path: this.at(orgId, "trips:answer"), body: { firstDay, lastDay, answered } }, opts);
  }

  /** Out of everything, with their files kept, for 30 days. */
  trash(orgId: string, assetIds: string[], opts: RequestOptions = {}): Promise<Changed> {
    return this.transport.request({ method: "POST", path: this.at(orgId, "assets:trash"), body: { assetIds } }, opts);
  }

  restore(orgId: string, assetIds: string[], opts: RequestOptions = {}): Promise<Changed> {
    return this.transport.request({ method: "POST", path: this.at(orgId, "assets:restore"), body: { assetIds } }, opts);
  }

  /** For good, and only from the trash: the files on the person's own storage go too, after some days or at once. Up to 100. */
  deleteForever(orgId: string, assetIds: string[], { deleteFilesNow, ...opts }: RequestOptions & DeleteFilesOptions = {}): Promise<Changed> {
    return this.transport.request({ method: "POST", path: this.at(orgId, "assets:delete"), body: { assetIds, ...(deleteFilesNow ? { deleteFilesNow } : {}) } }, opts);
  }

  trashed(orgId: string, cursor?: string, opts: RequestOptions = {}) {
    return this.transport.requestWithEnvelope<PhotoAsset[]>({ method: "GET", path: this.at(orgId, "trash"), query: { cursor } }, opts);
  }

  /** Deletes what is in the trash for good, 100 at a time: call again while `more`. */
  emptyTrash(orgId: string, { deleteFilesNow, ...opts }: RequestOptions & DeleteFilesOptions = {}): Promise<{ changed: number; more: boolean; filesLocked?: LockedFiles; filesLeft?: number }> {
    return this.transport.request({ method: "POST", path: this.at(orgId, "trash:empty"), ...(deleteFilesNow ? { body: { deleteFilesNow } } : {}) }, opts);
  }

  /** Puts back what is in the trash, 500 at a time: call again while `more`. */
  restoreTrash(orgId: string, opts: RequestOptions = {}): Promise<{ changed: number; more: boolean }> {
    return this.transport.request({ method: "POST", path: this.at(orgId, "trash:restore") }, opts);
  }

  /**
   * What changed since a cursor ("now" for where the log ends), or since this
   * device last acknowledged. `PhotoMirror` keeps a copy up to date with it.
   */
  changes(orgId: string, from: { since: string; limit?: number } | { device: string; limit?: number }, opts: RequestOptions = {}): Promise<PhotoChanges> {
    return this.transport.request({ method: "GET", path: this.at(orgId, "changes"), query: { ...from } }, opts);
  }

  /** This device has kept what it read up to a cursor. */
  ackChanges(orgId: string, device: string, cursor: string, opts: RequestOptions = {}): Promise<{ device: string; cursor: string }> {
    return this.transport.request({ method: "POST", path: this.at(orgId, "changes:ack"), body: { device, cursor } }, opts);
  }

  /** How an album, or these photos, split into archives of a size that can be sent. */
  planDownload(orgId: string, what: { albumId: string } | { assetIds: string[] }, opts: RequestOptions = {}): Promise<DownloadPlan> {
    return this.transport.request({ method: "POST", path: this.at(orgId, "downloads:plan"), body: what }, opts);
  }

  /** One archive of a plan, as a ZIP to stream from `body`. */
  downloadArchive(orgId: string, assetIds: string[], name?: string, signal?: AbortSignal): Promise<Response> {
    return this.transport.raw("POST", this.at(orgId, "downloads:archive"), { body: JSON.stringify({ assetIds, name }), headers: { "content-type": "application/json" }, ...(signal ? { signal } : {}) });
  }
}
