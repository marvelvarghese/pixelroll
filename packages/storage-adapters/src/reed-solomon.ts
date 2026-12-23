// Reed–Solomon over GF(2⁸) (placement design §1; PXP-12): a file is cut into k
// equal data shards, and m parity shards are computed from them, so that any k
// of the k+m give the file back.
//
// The standard construction: the field is x⁸+x⁴+x³+x²+1 (0x11d); the data shards
// are the file itself (systematic), and row r of the parity matrix is a Cauchy
// row, 1/((k+r) ⊕ i). Every square part of a Cauchy matrix can be inverted, so
// every choice of k shards works. Each shard is a linear combination of any k
// others, so making parity, repairing a shard and reading round a lost one are
// the same calculation with other factors.

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = EXP[i + 255] = x;
  LOG[x] = i;
  x = (x << 1) ^ (x & 0x80 ? 0x11d : 0);
}
export const gfMul = (a: number, b: number): number => (a && b ? EXP[LOG[a]! + LOG[b]!]! : 0);
export const gfInv = (a: number): number => {
  if (a === 0) throw new RangeError("0 has no inverse");
  return EXP[255 - LOG[a]!]!;
};

/** Which data shards, by how much, make shard `index`. */
function row(k: number, index: number): Uint8Array {
  return Uint8Array.from({ length: k }, (_, i) => (index < k ? Number(i === index) : gfInv(index ^ i)));
}

/** The inverse of a k×k matrix, by Gauss–Jordan. */
function invert(m: Uint8Array[]): Uint8Array[] {
  const k = m.length;
  const a = m.map((r) => Uint8Array.from(r));
  const out = m.map((_, i) => Uint8Array.from({ length: k }, (__, j) => Number(i === j)));
  for (let c = 0; c < k; c++) {
    const p = a.findIndex((r, i) => i >= c && r[c] !== 0);
    if (p < 0) throw new RangeError("these shards do not determine the file");
    [a[c], a[p]] = [a[p]!, a[c]!];
    [out[c], out[p]] = [out[p]!, out[c]!];
    const f = gfInv(a[c]![c]!);
    for (let j = 0; j < k; j++) {
      a[c]![j] = gfMul(a[c]![j]!, f);
      out[c]![j] = gfMul(out[c]![j]!, f);
    }
    for (let i = 0; i < k; i++) {
      const g = a[i]![c]!;
      if (i === c || g === 0) continue;
      for (let j = 0; j < k; j++) {
        a[i]![j]! ^= gfMul(g, a[c]![j]!);
        out[i]![j]! ^= gfMul(g, out[c]![j]!);
      }
    }
  }
  return out;
}

/** The factors that make shard `want` from these k different shards, in their order. */
export function factorsFor(k: number, m: number, have: readonly number[], want: number): Uint8Array {
  const all = [...have, want];
  if (k < 1 || m < 0 || k + m > 256 || have.length !== k || new Set(have).size !== k || all.some((i) => !Number.isInteger(i) || i < 0 || i >= k + m)) throw new RangeError("k different shards are needed");
  const inverse = invert(have.map((i) => row(k, i)));
  const w = row(k, want);
  return Uint8Array.from({ length: k }, (_, j) => w.reduce((sum, x, i) => sum ^ gfMul(x, inverse[i]![j]!), 0));
}

const tables = new Map<number, Uint8Array>();
/** Everything times `f`: a look-up for each byte is much faster than two logarithms. */
function timesTable(f: number): Uint8Array {
  let t = tables.get(f);
  if (!t) tables.set(f, (t = Uint8Array.from({ length: 256 }, (_, b) => gfMul(f, b))));
  return t;
}

/** The sum of `inputs`, each times its factor. All are of one length. */
export function combine(factors: Uint8Array, inputs: readonly Uint8Array[]): Uint8Array {
  const n = inputs[0]?.byteLength ?? 0;
  if (inputs.length !== factors.length || inputs.some((x) => x.byteLength !== n)) throw new RangeError("inputs of one length, one for each factor");
  const out = new Uint8Array(n);
  inputs.forEach((x, i) => {
    const f = factors[i]!;
    if (f === 0) return;
    if (f === 1) for (let j = 0; j < n; j++) out[j]! ^= x[j]!;
    else {
      const t = timesTable(f);
      for (let j = 0; j < n; j++) out[j]! ^= t[x[j]!]!;
    }
  });
  return out;
}
