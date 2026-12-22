import { hashOf } from "./hash.js";
import { AdapterError, type FileEntry, type StorageAdapter, type StoredObject } from "./types.js";

// The conformance suite every adapter must pass (storage-hub plan, PXH-1): the
// same checks run in Jest against fakes and local servers, and against a real
// account. It has no test framework in it: a check resolves, or throws why not.
//
// Every check writes under its own prefix and removes what it wrote, so it is
// safe to run on an account that holds other files.

export interface ConformanceOptions {
  /** Where to write, e.g. `.pixelroll/conformance-<random>`. */
  prefix?: string;
  /** The same adapter with a credential the provider must refuse. */
  denied?: StorageAdapter;
  /** How long to keep asking a provider whose listings lag its writes. */
  settleMs?: number;
}

export interface ConformanceCheck {
  name: string;
  run(): Promise<void>;
}

export interface ConformanceReport {
  provider: string;
  passed: number;
  failed: number;
  checks: { name: string; ok: boolean; ms: number; detail?: string }[];
}

function assert(cond: unknown, why: string): asserts cond {
  if (!cond) throw new Error(why);
}

/** Deterministic, incompressible-looking bytes, different for each seed. */
export function sampleBytes(size: number, seed = 1): Uint8Array {
  const out = new Uint8Array(size);
  let x = (seed * 2654435761) >>> 0 || 1;
  for (let i = 0; i < size; i++) {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    out[i] = x & 0xff;
  }
  return out;
}

function same(a: Uint8Array, b: Uint8Array): boolean {
  return a.byteLength === b.byteLength && a.every((v, i) => v === b[i]);
}

async function bytesOf(res: Response | null, what: string): Promise<Uint8Array> {
  assert(res, `${what}: expected the object, got null`);
  return new Uint8Array(await res.arrayBuffer());
}

export function conformanceChecks(a: StorageAdapter, opts: ConformanceOptions = {}): ConformanceCheck[] {
  const base = opts.prefix ?? `.pixelroll/conformance-${crypto.randomUUID().slice(0, 8)}`;
  const settleMs = opts.settleMs ?? 0;

  /** Runs a check body with a writer that cleans up after it. */
  const check = (name: string, body: (dir: string, put: (key: string, bytes: Uint8Array, type?: string) => Promise<StoredObject>) => Promise<void>): ConformanceCheck => ({
    name,
    async run() {
      const dir = `${base}/${name.replace(/[^a-z0-9]+/gi, "-").toLowerCase().slice(0, 40)}`;
      const written = new Set<string>();
      try {
        await body(dir, async (key, bytes, type = "application/octet-stream") => {
          const s = await a.put(key, bytes, type);
          written.add(s.path);
          return s;
        });
      } finally {
        for (const p of written) await a.delete(p).catch(() => undefined);
      }
    },
  });

  /** Everything the listing shows under a prefix, page by page. */
  const listAll = async (prefix: string, limit?: number): Promise<{ entries: FileEntry[]; pages: number }> => {
    const entries: FileEntry[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page = await a.list({ prefix, cursor, ...(limit ? { limit } : {}) });
      if (limit) assert(page.entries.length <= limit, `a page held ${page.entries.length} entries, over the limit of ${limit}`);
      entries.push(...page.entries);
      cursor = page.cursor;
      assert(++pages <= 200, "the listing never ended");
    } while (cursor);
    return { entries, pages };
  };

  const eventually = async <T>(read: () => Promise<T>, good: (v: T) => boolean): Promise<T> => {
    const until = Date.now() + settleMs;
    for (;;) {
      const v = await read();
      if (good(v) || Date.now() >= until) return v;
      await new Promise((r) => setTimeout(r, Math.min(1000, settleMs / 4)));
    }
  };

  const checks: ConformanceCheck[] = [
    check("put, head and get return the same bytes", async (dir, put) => {
      const body = sampleBytes(70_001, 1);
      const s = await put(`${dir}/a.bin`, body);
      assert(s.path, "put returned no path");
      assert(s.sizeBytes === body.byteLength, `put reported ${s.sizeBytes} bytes, wrote ${body.byteLength}`);
      assert(s.checksumKind === a.capabilities.checksumKind, `put reported a ${s.checksumKind}, the capability says ${a.capabilities.checksumKind}`);
      const h = await a.head(s.path);
      assert(h, "head found nothing after put");
      assert(h.sizeBytes === body.byteLength, `head reported ${h.sizeBytes} bytes`);
      assert(h.providerChecksum === s.providerChecksum, `head's checksum ${h.providerChecksum} is not put's ${s.providerChecksum}`);
      assert(same(await bytesOf(await a.get(s.path), "get"), body), "get returned other bytes");
    }),

    check("the provider's checksum is the one computed here", async (dir, put) => {
      const body = sampleBytes(12_345, 2);
      const s = await put(`${dir}/sum.bin`, body);
      // An ETag need not be a content hash (multipart, encryption at rest).
      if (s.checksumKind === "etag" || s.providerChecksum === null) return;
      const mine = hashOf(s.checksumKind, body);
      assert(s.providerChecksum.toLowerCase() === mine.toLowerCase(), `provider says ${s.providerChecksum}, computed ${mine}`);
    }),

    check("an empty file", async (dir, put) => {
      const s = await put(`${dir}/empty.txt`, new Uint8Array(), "text/plain");
      assert((await a.head(s.path))?.sizeBytes === 0, "head did not report 0 bytes");
      assert((await bytesOf(await a.get(s.path), "get")).byteLength === 0, "get returned bytes");
    }),

    check("names with spaces, symbols and other scripts", async (dir, put) => {
      const names = ["Été à la plage (1).jpg", "50% + tax & more #2.txt", "写真/2024 年.heic", "it's ~ok~.jpg"];
      for (const [i, n] of names.entries()) {
        const body = sampleBytes(64 + i, 10 + i);
        const s = await put(`${dir}/${n}`, body);
        assert(same(await bytesOf(await a.get(s.path), n), body), `${n}: get returned other bytes`);
      }
      const want = names.map((n) => `${dir}/${n}`.normalize("NFC")).sort();
      const seen = await eventually(async () => (await listAll(`${dir}/`)).entries.map((e) => e.name.normalize("NFC")).sort(), (v) => v.length === want.length);
      assert(JSON.stringify(seen) === JSON.stringify(want), `listed ${JSON.stringify(seen)}`);
    }),

    check("ranged reads return exactly the bytes asked for", async (dir, put) => {
      const body = sampleBytes(10_000, 3);
      const s = await put(`${dir}/range.bin`, body);
      for (const range of [{ offset: 0, length: 1 }, { offset: 1234, length: 4321 }, { offset: 9990 }, { offset: 9000, length: 5000 }]) {
        const got = await bytesOf(await a.get(s.path, { range }), "ranged get");
        const want = body.subarray(range.offset, range.length === undefined ? undefined : range.offset + range.length);
        assert(same(got, want), `range ${JSON.stringify(range)} returned ${got.byteLength} bytes, wanted ${want.byteLength}`);
      }
    }),

    check("overwrite replaces the bytes in place", async (dir, put) => {
      const s = await put(`${dir}/o.bin`, sampleBytes(500, 4));
      const next = sampleBytes(700, 5);
      const o = await a.overwrite(s.path, next, "application/octet-stream");
      assert(o.path === s.path, `overwrite moved the file from ${s.path} to ${o.path}`);
      assert(same(await bytesOf(await a.get(s.path), "get"), next), "get returned the old bytes");
      const h = await a.head(s.path);
      assert(h?.sizeBytes === 700, `head reported ${h?.sizeBytes} bytes`);
      assert(h.providerChecksum === o.providerChecksum, "head's checksum is not overwrite's");
      if (s.providerChecksum) assert(h.providerChecksum !== s.providerChecksum, "the checksum did not change with the bytes");
    }),

    check("what is not there is null, and deleting it is fine", async (dir, put) => {
      const s = await put(`${dir}/gone.bin`, sampleBytes(10, 6));
      await a.delete(s.path);
      assert((await a.head(s.path)) === null, "head found a deleted file");
      assert((await a.get(s.path)) === null, "get found a deleted file");
      assert((await a.get(s.path, { range: { offset: 0, length: 4 } })) === null, "a ranged get found a deleted file");
      await a.delete(s.path);
    }),

    check("listing pages through every file once", async (dir, put) => {
      const want = new Map<string, StoredObject>();
      for (let i = 0; i < 5; i++) {
        const key = `${dir}/${i % 2 ? "odd/deep" : "even"}/f${i}.bin`;
        want.set(key, await put(key, sampleBytes(100 + i, 20 + i)));
      }
      const { entries } = await eventually(() => listAll(`${dir}/`, 2), (v) => v.entries.length === want.size);
      assert(entries.length === want.size, `listed ${entries.length} of ${want.size}: ${entries.map((e) => e.name).join(", ")}`);
      for (const e of entries) {
        const w = want.get(e.name);
        assert(w, `listed ${e.name}, which was not written`);
        assert(e.path === w.path, `${e.name}: listed path ${e.path}, put said ${w.path}`);
        assert(e.sizeBytes === w.sizeBytes, `${e.name}: listed ${e.sizeBytes} bytes, wrote ${w.sizeBytes}`);
        assert(e.providerChecksum === null || w.providerChecksum === null || e.providerChecksum === w.providerChecksum, `${e.name}: listed checksum ${e.providerChecksum}, put said ${w.providerChecksum}`);
      }
    }),

    check("a prefix that matches nothing lists nothing", async (dir) => {
      const { entries } = await listAll(`${dir}/nothing-here/`);
      assert(entries.length === 0, `listed ${entries.length}`);
    }),

    check("keys that would escape the root are refused", async () => {
      for (const key of ["../up.bin", "a/../../up.bin", "/abs.bin", "a//b.bin", ""]) {
        const err = await a.put(key, new Uint8Array([1]), "text/plain").then(() => null, (e: unknown) => e);
        assert(err instanceof AdapterError && err.code === "invalid", `"${key}" was not refused`);
      }
    }),

    check("quota", async () => {
      const q = await a.quota();
      if (!a.capabilities.quotaApi) return assert(q === null, "quota answered, but the capability says the provider has none");
      assert(q && q.usedBytes !== null && q.usedBytes >= 0, `quota answered ${JSON.stringify(q)}`);
      assert(q.totalBytes === null || q.totalBytes > 0, `quota answered ${JSON.stringify(q)}`);
    }),
  ];

  if (opts.denied) {
    const denied = opts.denied;
    checks.push(
      check("a refused credential is an auth or scope error", async () => {
        const err = await denied.list({ limit: 1 }).then(() => null, (e: unknown) => e);
        assert(err instanceof AdapterError, `expected an AdapterError, got ${String(err)}`);
        assert(err.code === "auth" || err.code === "scope", `the error's code is ${err.code}`);
      }),
    );
  }
  return checks;
}

/** Runs every check in turn and reports; never throws. */
export async function runConformance(a: StorageAdapter, opts: ConformanceOptions = {}): Promise<ConformanceReport> {
  const report: ConformanceReport = { provider: a.provider, passed: 0, failed: 0, checks: [] };
  for (const c of conformanceChecks(a, opts)) {
    const started = Date.now();
    try {
      await c.run();
      report.passed++;
      report.checks.push({ name: c.name, ok: true, ms: Date.now() - started });
    } catch (err) {
      report.failed++;
      report.checks.push({ name: c.name, ok: false, ms: Date.now() - started, detail: err instanceof Error ? err.message : String(err) });
    }
  }
  return report;
}
