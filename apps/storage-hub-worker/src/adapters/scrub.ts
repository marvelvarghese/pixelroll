import type { StorageAdapter } from "./types.js";

// One scrub pass over a replica (design §1.2 replica.state, PX-15 schedules it):
// compare what the provider reports now with what the index recorded when
// the copy was written. A cheap pass compares the provider checksum
// (Drive md5Checksum, S3/R2 ETag) and size; a deep pass reads the bytes and
// recomputes SHA-256, which catches what a provider checksum cannot (a
// provider that rewrites ETags, or a stored hash we cannot trust).

export interface ExpectedReplica {
  adapter: StorageAdapter;
  path: string;
  providerChecksum: string | null;
  sizeBytes: number;
  sha256?: string;
}

export type ScrubState = "ok" | "missing" | "mismatch" | "error";

export interface ScrubResult {
  connection: string;
  provider: string;
  path: string;
  state: ScrubState;
  reason?: string;
  latencyMs: number;
}

async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function scrubReplica(r: ExpectedReplica, deep: boolean): Promise<ScrubResult> {
  const started = Date.now();
  const base = { connection: r.adapter.label, provider: r.adapter.provider, path: r.path };
  try {
    const now = await r.adapter.head(r.path);
    if (!now) return { ...base, state: "missing", latencyMs: Date.now() - started };
    if (r.providerChecksum && now.providerChecksum && now.providerChecksum !== r.providerChecksum) {
      return { ...base, state: "mismatch", reason: "provider checksum changed", latencyMs: Date.now() - started };
    }
    if (now.sizeBytes && r.sizeBytes && now.sizeBytes !== r.sizeBytes) {
      return { ...base, state: "mismatch", reason: "size changed", latencyMs: Date.now() - started };
    }
    if (deep && r.sha256) {
      const res = await r.adapter.get(r.path);
      if (!res) return { ...base, state: "missing", latencyMs: Date.now() - started };
      if ((await sha256Hex(await res.arrayBuffer())) !== r.sha256) {
        return { ...base, state: "mismatch", reason: "content hash differs", latencyMs: Date.now() - started };
      }
    }
    return { ...base, state: "ok", latencyMs: Date.now() - started };
  } catch (err) {
    return { ...base, state: "error", reason: String(err), latencyMs: Date.now() - started };
  }
}

export async function scrubAll(replicas: ExpectedReplica[], deep: boolean): Promise<ScrubResult[]> {
  return Promise.all(replicas.map((r) => scrubReplica(r, deep)));
}
