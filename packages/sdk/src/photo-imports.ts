import type { ImmichCheck, ImportItem, ImportItemState, ImportSourceManifest, NewImmichImport, NewPhotoImport, PhotoImport, ResumeImport } from "@saas/contracts/photos-imports";

import type { RequestOptions, Transport } from "./transport.js";

const enc = encodeURIComponent;

/** Bringing photos in from where they already are. An import goes on by itself; ask how it is with `get`. */
export class PhotoImportsClient {
  constructor(private readonly transport: Transport) {}

  private at(orgId: string, importId?: string, rest = ""): string {
    return `/v1/organizations/${enc(orgId)}/photos/imports${importId === undefined ? "" : `/${enc(importId)}`}${rest}`;
  }

  /** What can be imported from, and what each asks for. */
  sources(orgId: string, opts: RequestOptions = {}): Promise<ImportSourceManifest[]> {
    return this.transport.request({ method: "GET", path: `${this.at(orgId)}/sources` }, opts);
  }

  /** Asks an Immich server what is there, before anything is imported. The key is not kept. */
  check(orgId: string, libraryId: string, source: Pick<NewImmichImport, "kind" | "url" | "apiKey">, opts: RequestOptions = {}): Promise<ImmichCheck> {
    return this.transport.request({ method: "POST", path: `/v1/organizations/${enc(orgId)}/photos/libraries/${enc(libraryId)}/imports:check`, body: source }, opts);
  }

  /** Where to sign in to Google before `start` with `kind: "picker"`; `provider_not_configured` when this server has no Google client. */
  connectGoogle(orgId: string, returnTo: string, opts: RequestOptions = {}): Promise<{ url: string }> {
    return this.transport.request({ method: "POST", path: `${this.at(orgId)}:connect`, body: { returnTo } }, opts);
  }

  /** `kind: "folder"` takes in the photos of a folder on a connection where they are: nothing is moved, and the files stay the person's. `kind: "immich"` copies a server's photos, with their albums. */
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

  /** Goes on where it stopped, and tries what failed again; `key_needed` asks for the server's key once more. */
  resume(orgId: string, importId: string, body: ResumeImport = {}, opts: RequestOptions = {}): Promise<PhotoImport> {
    return this.transport.request({ method: "POST", path: this.at(orgId, importId, ":resume"), body }, opts);
  }

  /** Puts what it added in the trash, from where it can be taken back for 30 days. */
  undo(orgId: string, importId: string, opts: RequestOptions = {}): Promise<PhotoImport> {
    return this.transport.request({ method: "POST", path: this.at(orgId, importId, ":undo") }, opts);
  }
}
