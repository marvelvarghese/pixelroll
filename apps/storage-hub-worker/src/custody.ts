import type { OAuthAvailability } from "@saas/contracts/photos";
import { AzureBlobAdapter, BoxAdapter, DriveAdapter, DropboxAdapter, OneDriveAdapter, PCloudAdapter, S3Adapter, WebDavAdapter, type StorageAdapter } from "@saas/storage-adapters";

// The custody client: storage-hub stores and mints credentials through
// integrations-worker's internal routes (PX-12) and never keeps a secret.

export type Minted =
  | { kind: "s3"; provider: "s3-compatible"; facts?: Record<string, unknown>; endpoint: string; bucket: string; region: string; accessKeyId: string; secretAccessKey: string }
  | { kind: "basic"; provider: "webdav"; facts?: Record<string, unknown>; url: string; username: string; password: string }
  | { kind: "account_key"; provider: "azure-blob"; facts?: Record<string, unknown>; url: string; account: string; container: string; accountKey: string }
  | { kind: "oauth"; provider: "google-drive" | "dropbox" | "onedrive" | "box" | "pcloud"; accessToken: string; expiresIn: number; facts: { accountEmail?: string; access?: "app" | "full"; apiHost?: string } };

export class CustodyError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(integrations: Fetcher | undefined, path: string, body: unknown, requestId: string): Promise<T> {
  if (!integrations) throw new CustodyError(503, "internal_error", "Integrations service unavailable");
  const res = await integrations.fetch(`https://integrations.internal${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-request-id": requestId, "x-internal-caller": "storage-hub-worker" },
    body: JSON.stringify(body),
  });
  const parsed = (await res.json().catch(() => null)) as { data?: T; error?: { code?: string; message?: string; details?: unknown } } | null;
  if (!res.ok || !parsed?.data) {
    throw new CustodyError(res.status, parsed?.error?.code ?? "internal_error", parsed?.error?.message ?? `custody answered ${res.status}`);
  }
  return parsed.data;
}

export function storeCredential(integrations: Fetcher | undefined, provider: string, orgId: string, actorId: string, credentials: Record<string, unknown>, requestId: string) {
  return call<{ ref: string; facts: Record<string, unknown> }>(integrations, "/v1/internal/storage-credentials", { orgId, actorId, provider, credentials }, requestId);
}

/** `minSeconds`: how long a token has to last, for work that takes longer than one call. */
export function mintCredential(integrations: Fetcher | undefined, orgId: string, ref: string, requestId: string, minSeconds?: number) {
  return call<Minted>(integrations, `/v1/internal/storage-credentials/${encodeURIComponent(ref)}/mint`, { orgId, ...(minSeconds ? { minSeconds } : {}) }, requestId);
}

export function revokeCredential(integrations: Fetcher | undefined, orgId: string, ref: string, requestId: string) {
  return call<{ ref: string }>(integrations, `/v1/internal/storage-credentials/${encodeURIComponent(ref)}/revoke`, { orgId }, requestId);
}

export function startOAuth(integrations: Fetcher | undefined, provider: string, orgId: string, actorId: string, opts: { returnTo: string; access?: string }, requestId: string) {
  return call<{ url: string }>(integrations, `/v1/internal/storage-oauth/${provider}/start`, { orgId, actorId, ...opts }, requestId);
}

/** The longest that the list of providers waits to hear which can be signed in to. */
export const AVAILABLE_WAIT = { ms: 1500 };

/** The access levels of each provider that can be signed in to here; null when that cannot be found out, or not soon. */
export async function oauthAvailable(integrations: Fetcher | undefined, requestId: string): Promise<OAuthAvailability | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      call<OAuthAvailability>(integrations, "/v1/internal/storage-oauth/available", {}, requestId),
      new Promise<null>((r) => (timer = setTimeout(() => r(null), AVAILABLE_WAIT.ms))),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Providers that know PixelRoll's folder by an id, kept where the others keep a path. */
export const FOLDER_BY_ID = new Set(["google-drive", "box", "pcloud"]);

/** The adapter for a stored connection. */
export function adapterForRow(minted: Minted, row: { id: string; provider: string; root_path: string }): StorageAdapter {
  const byId = FOLDER_BY_ID.has(row.provider);
  return adapterFrom(minted, { label: row.id, rootPath: byId ? "" : row.root_path, ...(byId ? { folderId: row.root_path } : {}) });
}

/** The adapter for one connection, from a credential minted for this call. */
export function adapterFrom(minted: Minted, conn: { label: string; rootPath: string; folderId?: string }): StorageAdapter {
  if (minted.kind === "s3") {
    return new S3Adapter({
      endpoint: minted.endpoint,
      bucket: minted.bucket,
      region: minted.region,
      accessKeyId: minted.accessKeyId,
      secretAccessKey: minted.secretAccessKey,
      rootPath: conn.rootPath,
      label: conn.label,
    });
  }
  if (minted.kind === "basic") return new WebDavAdapter({ url: minted.url, username: minted.username, password: minted.password, rootPath: conn.rootPath, label: conn.label });
  if (minted.kind === "account_key") return new AzureBlobAdapter({ url: minted.url, account: minted.account, container: minted.container, accountKey: minted.accountKey, rootPath: conn.rootPath, label: conn.label });
  const access = minted.facts.access ?? "app";
  if (minted.provider === "dropbox") return new DropboxAdapter({ accessToken: minted.accessToken, root: conn.rootPath, access, label: conn.label });
  if (minted.provider === "onedrive") return new OneDriveAdapter({ accessToken: minted.accessToken, access, label: conn.label });
  if (!conn.folderId) throw new CustodyError(409, "connection_tripped", "This connection has no folder yet");
  if (minted.provider === "pcloud") return new PCloudAdapter({ accessToken: minted.accessToken, host: minted.facts.apiHost ?? "", folderId: conn.folderId, access, label: conn.label });
  if (minted.provider === "box") return new BoxAdapter({ accessToken: minted.accessToken, folderId: conn.folderId, access, label: conn.label });
  return new DriveAdapter({ accessToken: minted.accessToken, folderId: conn.folderId, access, label: conn.label });
}
