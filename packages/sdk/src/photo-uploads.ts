import type { CameraFolder, NewCameraFolder, NewUpload, PhotoUpload, StartedUpload, UploadLinks } from "@saas/contracts/photos";

import type { RequestOptions, Transport } from "./transport.js";

const enc = encodeURIComponent;

/**
 * Files too large for one request. These are the single steps;
 * `@saas/upload-client` puts them together, and is what an app wants.
 */
export class PhotoUploadsClient {
  constructor(private readonly transport: Transport) {}

  private at(orgId: string, uploadId?: string, rest = ""): string {
    return `/v1/organizations/${enc(orgId)}/photos/uploads${uploadId === undefined ? "" : `/${enc(uploadId)}`}${rest}`;
  }

  /** Starts an upload, finds the one that was cut off, or answers the photo that is that same file. */
  start(orgId: string, libraryId: string, file: NewUpload, opts: RequestOptions = {}): Promise<StartedUpload> {
    return this.transport.request({ method: "POST", path: `/v1/organizations/${enc(orgId)}/photos/libraries/${enc(libraryId)}/uploads`, body: file }, opts);
  }

  /** Mine that are not finished. */
  list(orgId: string, opts: RequestOptions = {}): Promise<PhotoUpload[]> {
    return this.transport.request({ method: "GET", path: this.at(orgId) }, opts);
  }

  get(orgId: string, uploadId: string, opts: RequestOptions = {}): Promise<PhotoUpload> {
    return this.transport.request({ method: "GET", path: this.at(orgId, uploadId) }, opts);
  }

  /** Where to send parts, straight to the person's storage. Each address is a secret; do not keep or log it. */
  links(orgId: string, uploadId: string, parts: number[], opts: RequestOptions = {}): Promise<UploadLinks> {
    return this.transport.request({ method: "POST", path: this.at(orgId, uploadId, "/links"), body: { parts } }, opts);
  }

  /** Sends bytes through PixelRoll. */
  async send(orgId: string, uploadId: string, offset: number, bytes: BodyInit, opts: RequestOptions = {}): Promise<PhotoUpload> {
    const res = await this.transport.raw("PUT", `${this.at(orgId, uploadId, "/content")}?offset=${offset}`, { body: bytes, headers: { "content-type": "application/octet-stream" }, ...(opts.signal ? { signal: opts.signal } : {}) });
    return ((await res.json()) as { data: PhotoUpload }).data;
  }

  /** Every byte is there. While the answer's state is `checking`, ask again. */
  complete(orgId: string, uploadId: string, checksum?: string, opts: RequestOptions = {}): Promise<PhotoUpload> {
    return this.transport.request({ method: "POST", path: this.at(orgId, uploadId, ":complete"), body: { checksum } }, opts);
  }

  /** Folders that a phone's camera upload fills, whose large files become photos. */
  cameraFolders(orgId: string, opts: RequestOptions = {}): Promise<CameraFolder[]> {
    return this.transport.request({ method: "GET", path: `/v1/organizations/${enc(orgId)}/photos/camera-folders` }, opts);
  }

  addCameraFolder(orgId: string, folder: NewCameraFolder, opts: RequestOptions = {}): Promise<CameraFolder> {
    return this.transport.request({ method: "POST", path: `/v1/organizations/${enc(orgId)}/photos/camera-folders`, body: folder }, opts);
  }

  /** The photos it brought stay, and so does the folder. */
  removeCameraFolder(orgId: string, id: string, opts: RequestOptions = {}): Promise<{ id: string; removed: true }> {
    return this.transport.request({ method: "DELETE", path: `/v1/organizations/${enc(orgId)}/photos/camera-folders/${enc(id)}` }, opts);
  }

  /** Gives up, and leaves nothing on the storage. */
  cancel(orgId: string, uploadId: string, opts: RequestOptions = {}): Promise<{ id: string; cancelled: true }> {
    return this.transport.request({ method: "DELETE", path: this.at(orgId, uploadId) }, opts);
  }
}
