import type { PhotosHealth, StorageHealth } from "@saas/contracts/photos";

import type { Transport, RequestOptions } from "./transport.js";

/**
 * Photos and storage client (design §2.1, §2.2).
 *
 * Org-scoped: every method takes `orgId` first. Maps to photos-worker and
 * storage-hub-worker through the api-edge photos facade.
 */
export class PhotosClient {
  constructor(private readonly transport: Transport) {}

  /** GET /v1/organizations/:orgId/photos/health */
  health(orgId: string, opts: RequestOptions = {}): Promise<PhotosHealth> {
    return this.transport.request<PhotosHealth>(
      { method: "GET", path: `/v1/organizations/${encodeURIComponent(orgId)}/photos/health` },
      opts,
    );
  }

  /** GET /v1/organizations/:orgId/storage/health */
  storageHealth(orgId: string, opts: RequestOptions = {}): Promise<StorageHealth> {
    return this.transport.request<StorageHealth>(
      { method: "GET", path: `/v1/organizations/${encodeURIComponent(orgId)}/storage/health` },
      opts,
    );
  }
}
