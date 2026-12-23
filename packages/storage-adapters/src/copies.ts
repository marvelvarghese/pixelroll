import type { ByteRange, StorageAdapter, StoredObject } from "./types.js";

export interface ReplicaResult {
  provider: string;
  connection: string;
  ok: boolean;
  latencyMs: number;
  stored?: StoredObject;
  error?: string;
}

/** Writes the same bytes to every adapter at once; each result stands alone. */
export async function writeCopies(
  adapters: StorageAdapter[],
  key: string,
  body: Uint8Array,
  contentType: string,
): Promise<ReplicaResult[]> {
  return Promise.all(
    adapters.map(async (a) => {
      const started = Date.now();
      try {
        const stored = await a.put(key, body, contentType);
        return { provider: a.provider, connection: a.label, ok: true, latencyMs: Date.now() - started, stored };
      } catch (err) {
        return { provider: a.provider, connection: a.label, ok: false, latencyMs: Date.now() - started, error: String(err) };
      }
    }),
  );
}

export interface RaceWinner {
  provider: string;
  connection: string;
  latencyMs: number;
  response: Response;
}

/**
 * Reads from every replica at once and returns the first that answers with
 * the bytes; the losers' bodies are cancelled. Rejects when none has them.
 * With a range, the body is exactly those bytes.
 */
export async function readFirst(replicas: { adapter: StorageAdapter; path: string }[], range?: ByteRange): Promise<RaceWinner> {
  const started = Date.now();
  const attempts = replicas.map(async ({ adapter, path }) => {
    const res = await adapter.get(path, range ? { range } : {});
    if (!res) throw new Error(`${adapter.label}: missing`);
    return { provider: adapter.provider, connection: adapter.label, latencyMs: Date.now() - started, response: res };
  });
  const winner = await Promise.any(attempts);
  for (const p of attempts) {
    p.then((r) => {
      if (r !== winner) void r.response.body?.cancel();
    }).catch(() => undefined);
  }
  return winner;
}
