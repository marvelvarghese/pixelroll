// photos-worker bindings (design §0, §1.5). Every binding is optional so the
// worker answers its health route with what is and is not wired, instead of
// throwing, on dev (verify-only) and before a binding is provisioned.
export interface Env {
  /** Photos index shard 00 (design §1.5: DB_IDX_00 … DB_IDX_nn). */
  DB_IDX_00?: D1Database;
  /** Cloudflare Images binding: thumbnails and previews. */
  IMAGES?: ImagesBinding;
  /** Media Transformations binding: video previews. */
  MEDIA?: MediaBinding;
  /** The asset pipeline Workflow (PX-2 spike: a probe pipeline). */
  ASSET_PIPELINE?: Workflow;
  /** storage-hub-worker, over a service binding. */
  STORAGE_HUB_WORKER?: Fetcher;
  ENVIRONMENT: string;
}
