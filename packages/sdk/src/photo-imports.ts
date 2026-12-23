import type { ImportItem, ImportItemState, NewPhotoImport, PhotoImport } from "@saas/contracts/photos-imports";

import type { RequestOptions, Transport } from "./transport.js";

const enc = encodeURIComponent;

/** Bringing photos in from where they already are. An import goes on by itself; ask how it is with `get`. */
export class PhotoImportsClient {
  constructor(private readonly transport: Transport) {}

  private at(orgId: string, importId?: string, rest = ""): string {
    return `/v1/organizations/${enc(orgId)}/photos/imports${importId === undefined ? "" : `/${enc(importId)}`}${rest}`;
  }

  /** `kind: "folder"` takes in the photos of a folder on a connection where they are: nothing is moved, and the files stay the person's. */
  start(orgId: string, libraryId: string, source: NewPhotoImport, opts: RequestOptions = {}): Promise<PhotoImport> {
    return this.transport.request({ method: "POST", path: `/v1/organizations/${enc(orgId)}/photos/libraries/${enc(libraryId)}/imports`, body: source }, opts);
  }

  /** Mine, the newest first. */
  list(orgId: string, opts: RequestOptions = {}): Promise<PhotoImport[]> {
    return this.transport.request({ method: "GET", path: this.at(orgId) }, opts);
  }

  get(orgId: string, importId: string, opts: RequestOptions = {}): Promise<PhotoImport> {
    return this.transport.request({ method: "GET", path: this.at(orgId, importId) }, opts);
  }

  /** What became of each file, 100 at a time; with a state, only those: `skipped` and `failed` say why. */
  items(orgId: string, importId: string, query: { state?: ImportItemState; cursor?: string } = {}, opts: RequestOptions = {}) {
    return this.transport.requestWithEnvelope<ImportItem[]>({ method: "GET", path: this.at(orgId, importId, "/items"), query: { ...query } }, opts);
  }

  /** Stops it. What it added stays. */
  cancel(orgId: string, importId: string, opts: RequestOptions = {}): Promise<PhotoImport> {
    return this.transport.request({ method: "POST", path: this.at(orgId, importId, ":cancel") }, opts);
  }

  /** Goes on where it stopped, and tries what failed again. */
  resume(orgId: string, importId: string, opts: RequestOptions = {}): Promise<PhotoImport> {
    return this.transport.request({ method: "POST", path: this.at(orgId, importId, ":resume") }, opts);
  }

  /** Puts what it added in the trash, from where it can be taken back for 30 days. */
  undo(orgId: string, importId: string, opts: RequestOptions = {}): Promise<PhotoImport> {
    return this.transport.request({ method: "POST", path: this.at(orgId, importId, ":undo") }, opts);
  }
}
