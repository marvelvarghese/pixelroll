export interface Env {
  PLATFORM_DB?: D1Database;
  MEMBERSHIP_WORKER?: Fetcher;
  POLICY_WORKER?: Fetcher;
  BILLING_WORKER?: Fetcher;
  PROJECTS_WORKER?: Fetcher;
  ENVIRONMENT: string;

  // ── Per-environment secrets (wrangler secret put; never vars) ──
  // All optional until the GitHub App is registered for the environment
  // (saas-integrations risks-and-open-questions.md D1). The worker stays
  // dormant — health-only — while they are unset.

  /** Hex-encoded 256-bit key for installation-token-cache encryption (AES-256-GCM). */
  SECRET_ENCRYPTION_KEY?: string;
  /** HMAC key for the signed single-use connect-flow state. */
  INTEGRATIONS_STATE_SECRET?: string;
  /** GitHub App identity (per environment). */
  GITHUB_APP_ID?: string;
  /** PEM-encoded RS256 private key for App JWT minting. */
  GITHUB_APP_PRIVATE_KEY?: string;
  /** HMAC secret GitHub signs inbound webhook deliveries with. */
  GITHUB_APP_WEBHOOK_SECRET?: string;
  GITHUB_APP_CLIENT_ID?: string;
  GITHUB_APP_CLIENT_SECRET?: string;
  /** GitHub App slug, used to build the public install URL. */
  GITHUB_APP_SLUG?: string;

  // ── Storage credential custody (photos, PX-12) ──
  /** Hex-encoded 256-bit key for stored storage credentials (AES-256-GCM). */
  STORAGE_CREDENTIALS_KEY?: string;
  /** Google OAuth client for Google Drive connections (per environment). */
  GOOGLE_DRIVE_CLIENT_ID?: string;
  GOOGLE_DRIVE_CLIENT_SECRET?: string;
  /** Google OAuth client for choosing photos in Google Photos. */
  GOOGLE_PHOTOS_CLIENT_ID?: string;
  GOOGLE_PHOTOS_CLIENT_SECRET?: string;
  /** Dropbox app registered with App folder access. */
  DROPBOX_CLIENT_ID?: string;
  DROPBOX_CLIENT_SECRET?: string;
  /** Optional second Dropbox app, with Full Dropbox access, for "read everything". */
  DROPBOX_FULL_CLIENT_ID?: string;
  DROPBOX_FULL_CLIENT_SECRET?: string;
  /** Microsoft Entra app for OneDrive, personal and work or school. */
  ONEDRIVE_CLIENT_ID?: string;
  ONEDRIVE_CLIENT_SECRET?: string;
  /** Box app (User Authentication, OAuth 2.0). */
  BOX_CLIENT_ID?: string;
  BOX_CLIENT_SECRET?: string;
  /** pCloud app. */
  PCLOUD_CLIENT_ID?: string;
  PCLOUD_CLIENT_SECRET?: string;
  /** Public API origin (the OAuth redirect URI's base) and the console origin. */
  PUBLIC_API_URL?: string;
  CONSOLE_URL?: string;
}
