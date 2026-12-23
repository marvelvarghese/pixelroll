import type { ShardEnv } from "@saas/photos-db";

// photos-worker bindings (design §0, §1.5). Every binding is optional so the
// health route reports what is and is not wired instead of throwing, on dev
// (verify-only) and before a binding is provisioned.
export interface Env extends ShardEnv {
  /** Cloudflare Images binding: thumbnails and previews. */
  IMAGES?: ImagesBinding;
  /** Media Transformations binding: video previews. */
  MEDIA?: MediaBinding;
  /** The asset pipeline Workflow (PX-14 gives it its steps). */
  ASSET_PIPELINE?: Workflow;
  /** The import Workflow (PXM-1). */
  IMPORTS?: Workflow;
  /** The scrub Workflow (PX-15). */
  SCRUB?: Workflow;
  /** storage-hub-worker, over a service binding. */
  STORAGE_HUB_WORKER?: Fetcher;
  /** membership-worker: is the actor a member of the org. */
  MEMBERSHIP_WORKER?: Fetcher;
  /** The platform database: this Worker only adds events to it. */
  PLATFORM_DB?: D1Database;
  /** integrations-worker: custody of connected models' keys (PXI-1). */
  INTEGRATIONS_WORKER?: Fetcher;
  /** AiRunner Durable Objects: AI jobs and call caps, one per tenant (PXI-3). */
  AI_RUNNER?: DurableObjectNamespace;
  /** PeopleIndex Durable Objects: groups a library's faces, one per library (PXI-10). */
  PEOPLE_INDEX?: DurableObjectNamespace;
  /** "true": people may make encrypted libraries. Anything else, or nothing: they may not (encryption.ts). */
  ENCRYPTED_LIBRARIES?: string;
  ENVIRONMENT: string;
}
