export interface Env {
  PLATFORM_DB?: D1Database;
  POLICY_WORKER?: Fetcher;
  BILLING_WORKER?: Fetcher;
  NOTIFICATIONS_WORKER?: Fetcher;
  /** What somebody who leaves had shared ends there. See ./photos-client.ts. */
  PHOTOS_WORKER?: Fetcher;
  /** What their devices sign in with ends there. */
  IMMICH_GATEWAY_WORKER?: Fetcher;
  ENVIRONMENT: string;
  DEBUG_DELIVERY?: string;
  /** M0 / Solo profile switch — see ./solo-mode.ts. */
  SOLO_MODE?: string;
}
