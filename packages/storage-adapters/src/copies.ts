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

/** One place a file's bytes can be read from. */
export interface ReadSource {
  /** Says which one answered. */
  id: string;
  /** Null when the file is not there. With a range, the body is exactly those bytes. */
  get(range?: ByteRange): Promise<Response | null>;
}

export interface HedgedRead {
  /** Which source answered first; another may finish the body. */
  id: string;
  latencyMs: number;
  response: Response;
}

export interface HedgeOptions {
  range?: ByteRange;
  /** The file's size, to notice a body that ends early where the source does not say how long it is. */
  sizeBytes?: number;
  /** How long one is waited for before the next is asked too. */
  patienceMs?: number;
  /** What came of asking one: how long its first byte took, or null when it failed. */
  observe?: (id: string, latencyMs: number | null) => void;
}

const PATIENCE_MS = 400;

/**
 * Reads a file of which there are several copies (PXP-14). The first source is
 * asked; the next only when that one fails, or has not answered for a while: so
 * a slow provider costs a moment and a healthy one is all that is used. Whoever
 * answers first is read, and the others are let go.
 *
 * A body that breaks off is gone on with from another copy, at the byte where it
 * stopped: they are the same bytes. It fails only when no copy is left to try.
 */
export async function readHedged(sources: readonly ReadSource[], opts: HedgeOptions = {}): Promise<HedgedRead> {
  const first = await race(sources, opts.range, opts);
  const { response } = first;
  if (!response.body) return first;
  const said = response.headers.get("content-length");
  const from = opts.range?.offset ?? 0;
  const length = opts.range?.length ?? (opts.sizeBytes !== undefined ? opts.sizeBytes - from : said ? Number(said) : null);
  const body = goingOn(response, first.source, sources, from, length, opts);
  return { ...first, response: new Response(body, { status: response.status, headers: response.headers }) };
}

async function race(sources: readonly ReadSource[], range: ByteRange | undefined, opts: HedgeOptions): Promise<HedgedRead & { source: ReadSource }> {
  const errors: unknown[] = [];
  return new Promise((resolve, reject) => {
    let won = false;
    let next = 0;
    let running = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const start = (): void => {
      clearTimeout(timer);
      const source = sources[next++];
      if (won || !source) {
        if (!won && running === 0) reject(errors.length ? errors[0] : new Error("there is no copy to read"));
        return;
      }
      running++;
      const began = Date.now();
      if (next < sources.length) timer = setTimeout(start, opts.patienceMs ?? PATIENCE_MS);
      source.get(range).then(
        (res) => {
          running--;
          if (!res) throw new Error(`${source.id}: the file is not there`);
          const latencyMs = Date.now() - began;
          opts.observe?.(source.id, latencyMs);
          if (won) return void res.body?.cancel().catch(() => undefined);
          won = true;
          clearTimeout(timer);
          resolve({ id: source.id, latencyMs, response: res, source });
        },
        (err: unknown) => {
          running--;
          throw err;
        },
      ).catch((err: unknown) => {
        errors.push(err);
        if (won) return;
        opts.observe?.(source.id, null);
        start();
      });
    };
    start();
  });
}

function goingOn(response: Response, source: ReadSource, sources: readonly ReadSource[], from: number, length: number | null, opts: HedgeOptions): ReadableStream<Uint8Array> {
  const readerOf = (r: Response) => (r.body as ReadableStream<Uint8Array>).getReader();
  /** Where what this one said it would send ends. A file can be shorter than whoever asks believes. */
  const endOf = (r: Response) => (r.headers.has("content-length") ? sent + Number(r.headers.get("content-length")) : null);
  let sent = 0;
  let reader = readerOf(response);
  let end = endOf(response);
  let current = source;
  const failed = new Set<ReadSource>();
  /** The rest of it, from one that has not failed yet. */
  const another = async (err: unknown): Promise<void> => {
    failed.add(current);
    opts.observe?.(current.id, null);
    await reader.cancel().catch(() => undefined);
    const left = sources.filter((x) => !failed.has(x));
    if (left.length === 0) throw err;
    const rest: ByteRange = { offset: from + sent, ...(length === null ? {} : { length: length - sent }) };
    const next = await race(left, rest, opts).catch(() => null);
    if (!next?.response.body) throw err;
    current = next.source;
    reader = readerOf(next.response);
    end = endOf(next.response);
  };
  return new ReadableStream<Uint8Array>(
    {
      async pull(out) {
        for (;;) {
          if (length !== null && sent === length) {
            await reader.cancel().catch(() => undefined);
            return out.close();
          }
          let got: ReadableStreamReadResult<Uint8Array>;
          let quiet = false;
          try {
            got = await reader.read();
            quiet = got.done && length !== null && sent < (end ?? length);
            if (quiet) throw new Error(`${current.id}: the file ended early`);
          } catch (err) {
            try {
              await another(err);
            } catch (none) {
              // Every copy ends here, and none says it should not: then the file does.
              if (quiet && end === null) return out.close();
              throw none;
            }
            continue;
          }
          if (got.done) return out.close();
          const bytes = length === null ? got.value : got.value.subarray(0, length - sent);
          sent += bytes.byteLength;
          if (bytes.byteLength) return out.enqueue(bytes);
        }
      },
      cancel: (reason) => reader.cancel(reason),
    },
    { highWaterMark: 0 },
  );
}
