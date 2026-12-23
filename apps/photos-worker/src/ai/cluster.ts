// Grouping faces into people (ai-integrations design §4, PXI-10): DBSCAN, one
// face at a time, comparing exactly. Two faces are near when the cosine
// distance of their embeddings is at most 0.5; a face with three near faces,
// itself included, is a core, and a core and everything near it are one person.
// Both numbers are Immich's defaults for the same models.
//
// Without a vector index every face is compared with every other of its
// library. As 8-bit numbers 50,000 faces of 512 dimensions are 26 MB, and one
// pass over them takes some 30 ms, so that is where a library's index stops:
// faces past it still join people already known, but do not start new ones.

export const NEAR = 0.5;
export const CORE = 3;
export const MOST_FACES = 50_000;

/** An embedding as 8-bit numbers. Its largest value becomes 127; only its direction matters. */
export function pack(e: number[]): string {
  const most = Math.max(...e.map(Math.abs)) || 1;
  let s = "";
  for (const x of e) s += String.fromCharCode(Math.round((x / most) * 127) & 0xff);
  return btoa(s);
}

export function unpack(b64: string): Int8Array {
  const s = atob(b64);
  const out = new Int8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = (s.charCodeAt(i) << 24) >> 24;
  return out;
}

const norm = (v: Int8Array): number => {
  let n = 0;
  for (const x of v) n += x * x;
  return Math.sqrt(n) || 1;
};

/** The faces of one library found by one model, side by side in memory. */
export class Faces {
  readonly seqs: number[] = [];
  private data: Int8Array;
  private norms: number[] = [];

  constructor(private readonly dims: number) {
    this.data = new Int8Array(dims * 256);
  }

  get size(): number {
    return this.seqs.length;
  }

  add(seq: number, v: Int8Array): void {
    if (v.length !== this.dims) return;
    if ((this.size + 1) * this.dims > this.data.length) {
      const more = new Int8Array(Math.min(this.data.length * 2, MOST_FACES * this.dims));
      more.set(this.data);
      this.data = more;
    }
    this.data.set(v, this.size * this.dims);
    this.norms.push(norm(v));
    this.seqs.push(seq);
  }

  /** The places of the faces near `v` that `keep` allows, nearest first. */
  near(v: Int8Array, keep: (at: number) => boolean): number[] {
    if (v.length !== this.dims) return [];
    const { data, dims, norms } = this;
    const least = (1 - NEAR) * norm(v);
    const out: [number, number][] = [];
    for (let i = 0, at = 0; i < norms.length; i++, at += dims) {
      let dot = 0;
      for (let k = 0; k < dims; k++) dot += data[at + k]! * v[k]!;
      if (dot >= least * norms[i]! && keep(i)) out.push([i, dot / norms[i]!]);
    }
    return out.sort((a, b) => b[1] - a[1]).map(([i]) => i);
  }
}

/** Whose a face is, as last read. `gone`: deleted, or someone said it is nobody. */
export interface Owner {
  person: string | null;
  gone: boolean;
  /** How good a picture of the face it is, for choosing a cover. */
  quality: number;
}

export interface Placed {
  created: { id: string; cover: number }[];
  moved: { seq: number; personId: string }[];
  /** Given a person here, and still to be compared themselves: they may be cores too. */
  again: number[];
}

/** Compares waiting faces, in order. `owners` is by place in `faces`, and is kept up to date. */
export function placeFaces(faces: Faces, owners: Owner[], waiting: { seq: number; v: Int8Array }[], newPerson: () => string): Placed {
  const placeOf = new Map(faces.seqs.map((s, i) => [s, i]));
  const out: Placed = { created: [], moved: [], again: [] };
  const waits = new Set(waiting.map((w) => w.seq));
  for (const w of waiting) {
    waits.delete(w.seq);
    const at = placeOf.get(w.seq);
    const me = at === undefined ? null : owners[at]!;
    if (me?.gone) continue;
    const near = faces.near(w.v, (i) => !owners[i]!.gone);
    let person = me?.person ?? near.map((i) => owners[i]!.person).find(Boolean) ?? null;
    // Past the index a face is not among those it is compared with.
    const core = me !== null && near.length >= CORE;
    if (!person && core) {
      person = newPerson();
      const free = near.filter((i) => !owners[i]!.person);
      const cover = free.reduce((a, b) => (owners[b]!.quality > owners[a]!.quality ? b : a), at!);
      out.created.push({ id: person, cover: faces.seqs[cover]! });
    }
    if (!person) continue;
    if (!me?.person) {
      out.moved.push({ seq: w.seq, personId: person });
      if (me) me.person = person;
    }
    if (!core) continue;
    for (const i of near) {
      const o = owners[i]!;
      if (o.person) continue;
      o.person = person;
      out.moved.push({ seq: faces.seqs[i]!, personId: person });
      // Compared before, when it was not yet anyone's: compare it again.
      if (!waits.has(faces.seqs[i]!)) out.again.push(faces.seqs[i]!);
    }
  }
  return out;
}
