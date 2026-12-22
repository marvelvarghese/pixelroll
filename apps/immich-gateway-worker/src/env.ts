import type { ShardEnv } from "@saas/photos-db";

// immich-gateway-worker bindings (immich-server design). PX-18 adds the
// public Immich surface and the binding to photos-worker.
export interface Env extends ShardEnv {
  MEMBERSHIP_WORKER?: Fetcher;
  /** Where virtual servers are reached until the product has a domain: `<url>/s/<slug>`. */
  PUBLIC_GATEWAY_URL?: string;
  ENVIRONMENT: string;
}
