import type { ShardEnv } from "@saas/photos-db";

// immich-gateway-worker bindings (immich-server design). PX-18 adds the
// public Immich surface and the binding to photos-worker.
export interface Env extends ShardEnv {
  MEMBERSHIP_WORKER?: Fetcher;
  /** The native photos API (PX-19, PX-20 translate onto it). */
  PHOTOS_WORKER?: Fetcher;
  STORAGE_HUB_WORKER?: Fetcher;
  /** The console, where "Login with OAuth" confirms the sign-in. */
  CONSOLE_URL?: string;
  /** Where virtual servers are reached until the product has a domain: `<url>/s/<slug>`. */
  PUBLIC_GATEWAY_URL?: string;
  ENVIRONMENT: string;
}
