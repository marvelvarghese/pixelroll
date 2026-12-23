import { existsSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { rangedSource, readMetadata, typeOf, type MediaMetadata } from "@saas/media";

// The parsers over the corpus (docs/runbook.md), from ranged reads, as the
// pipeline reads a file on a provider. Fails when the corpus is not there.

const DIR = process.env.CORPUS_DIR ?? "";
type Row = { file: string; expected: Record<string, unknown>; thumbnail?: "icon" };
const HERE = join(process.cwd(), "corpus");
const real = (JSON.parse(readFileSync(join(HERE, "real.json"), "utf8")) as { sha256: string; ext: string; expected: Row["expected"]; thumbnail?: "icon" }[]).map((r) => ({ ...r, file: `${r.sha256.slice(0, 12)}.${r.ext}` }));
const made = existsSync(join(DIR, "generated.json")) ? (JSON.parse(readFileSync(join(DIR, "generated.json"), "utf8")) as Row[]) : [];

async function read(file: string): Promise<{ m: MediaMetadata | null; bytes: number }> {
  const fd = openSync(join(DIR, file), "r");
  let bytes = 0;
  const src = rangedSource(statSync(join(DIR, file)).size, async (offset, length) => {
    bytes += length;
    const b = Buffer.alloc(length);
    return new Uint8Array(b.subarray(0, readSync(fd, b, 0, length, offset)));
  });
  return { m: await readMetadata(src, typeOf("", file) ?? ""), bytes };
}

/** Rounding aside, the same. */
function same(want: unknown, got: unknown): boolean {
  if (typeof want === "number") return typeof got === "number" && Math.abs(want - got) <= Math.max(1e-4, Math.abs(want) * 0.02);
  if (Array.isArray(want)) return JSON.stringify(want) === JSON.stringify(got);
  if (typeof want === "object" && want) return typeof got === "object" && got !== null && Object.entries(want).every(([k, v]) => same(v, (got as Record<string, unknown>)[k]));
  return want === got;
}

it("has at least 200 files that should get a thumbnail", () => {
  expect([...real, ...made].filter((r) => r.thumbnail !== "icon").length).toBeGreaterThanOrEqual(200);
});

it.each([...real, ...made].map((r) => [r.file, r] as const))("%s", async (_, row) => {
  const { m, bytes } = await read(row.file);
  const wrong = Object.entries(row.expected).filter(([k, v]) => !same(v, m?.[k as keyof MediaMetadata])).map(([k, v]) => `${k}: want ${JSON.stringify(v)}, got ${JSON.stringify(m?.[k as keyof MediaMetadata])}`);
  expect(wrong).toEqual([]);
  expect(m!.width! * m!.height!).toBeGreaterThan(0);
  if (m!.kind === "raw") expect(Boolean(m!.previews?.length || m!.bitmap)).toBe(row.thumbnail !== "icon");
  expect(bytes).toBeLessThan(4 * 1024 * 1024);
});
