import type { ShardEnv } from "@saas/photos-db";

// immich-gateway-worker bindings (immich-server design). PX-18 adds the
// public Immich surface and the binding to photos-worker.
export interface Env extends ShardEnv {
  MEMBERSHIP_WORKER?: Fetcher;
  /** The native photos API (PX-19, PX-20 translate onto it). */
  PHOTOS_WORKER?: Fetcher;
  STORAGE_HUB_WORKER?: Fetcher;
  /** The platform database: this Worker only adds audit entries to it. */
  PLATFORM_DB?: D1Database;
  /** The console, where "Login with OAuth" confirms the sign-in. */
  CONSOLE_URL?: string;
  /** Where virtual servers are reached until the product has a domain: `<url>/s/<slug>`. */
  PUBLIC_GATEWAY_URL?: string;
  /** The source of this deployment, named by `/api/server/about` (AGPL-3.0 §13, PXO-1). */
  SOURCE_URL?: string;
  /** The domain servers are under, as `<slug>.<domain>`, once there is one with a route to this Worker. */
  SERVERS_DOMAIN?: string;
  /** Majors of the Immich app let in besides the pinned one, with commas between: once each has been tried. */
  ALSO_APP_MAJORS?: string;
  /** The map's styles (MapLibre style JSON). Unset: no map, as Immich's own tile service is not ours to use. */
  MAP_LIGHT_STYLE_URL?: string;
  MAP_DARK_STYLE_URL?: string;
  /**
   * Cloudflare for SaaS (PXK-3): the zone custom hostnames are added to, a token
   * that may only edit them there (SSL and Certificates: Edit), and the name
   * their owners point a CNAME at. Without all three, custom hostnames are off.
   */
  IMMICH_HOSTNAMES_ZONE_ID?: string;
  IMMICH_HOSTNAMES_TOKEN?: string;
  IMMICH_HOSTNAMES_TARGET?: string;
  /** 64 hex digits, made at the first deploy: encrypts the keys of shared links, so that the app can show them (PXK-5). */
  IMMICH_LINKS_KEY?: string;
  ENVIRONMENT: string;
}
