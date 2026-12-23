// photos-worker's calls to integrations-worker's custody of keys: a model's
// (PXI-1), and that of a server photos are imported from (PXM-2).
// A secret is held only while it is being used.

export class AiCustodyError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`custody: ${code} (${status})`);
  }
}

async function call<T>(integrations: Fetcher | undefined, path: string, body: unknown, requestId: string, kind = "ai-credentials"): Promise<T> {
  if (!integrations) throw new AiCustodyError(503, "internal_error");
  const res = await integrations.fetch(`https://integrations.internal/v1/internal/${kind}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-request-id": requestId, "x-internal-caller": "photos-worker" },
    body: JSON.stringify(body),
  });
  const parsed = (await res.json().catch(() => null)) as { data?: T; error?: { code?: string } } | null;
  if (!res.ok || !parsed?.data) throw new AiCustodyError(res.status, parsed?.error?.code ?? "internal_error");
  return parsed.data;
}

export const storeAiSecrets = (f: Fetcher | undefined, v: { orgId: string; actorId: string; provider: string; secrets: Record<string, string> }, requestId: string) => call<{ ref: string }>(f, "", v, requestId);
export const mintAiSecrets = async (f: Fetcher | undefined, orgId: string, ref: string, requestId: string) =>
  (await call<{ secrets: Record<string, string> }>(f, `/${encodeURIComponent(ref)}/mint`, { orgId }, requestId)).secrets;
export const revokeAiSecrets = (f: Fetcher | undefined, orgId: string, ref: string, requestId: string) => call<{ ref: string }>(f, `/${encodeURIComponent(ref)}/revoke`, { orgId }, requestId);

const IMPORTS = "import-credentials";
export const storeImportKey = async (f: Fetcher | undefined, v: { orgId: string; actorId: string; provider: string; apiKey: string }, requestId: string) =>
  (await call<{ ref: string }>(f, "", { orgId: v.orgId, actorId: v.actorId, provider: v.provider, secrets: { apiKey: v.apiKey } }, requestId, IMPORTS)).ref;
/** The key, or null when it was erased. */
export const mintImportKey = async (f: Fetcher | undefined, orgId: string, ref: string, requestId: string): Promise<string | null> => {
  try {
    return (await call<{ secrets: Record<string, string> }>(f, `/${encodeURIComponent(ref)}/mint`, { orgId }, requestId, IMPORTS)).secrets.apiKey ?? null;
  } catch (err) {
    if (err instanceof AiCustodyError && err.status === 404) return null;
    throw err;
  }
};
/** Erases it. One that is gone already is as good. */
export const eraseImportKey = async (f: Fetcher | undefined, orgId: string, ref: string, requestId: string): Promise<void> => {
  await call(f, `/${encodeURIComponent(ref)}/revoke`, { orgId }, requestId, IMPORTS).catch((err: unknown) => {
    if (!(err instanceof AiCustodyError && err.status === 404)) throw err;
  });
};
