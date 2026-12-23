import { ascii, view, type ByteSource } from "./source.js";

// ISO base media boxes: the structure of HEIC, AVIF, CR3, MP4 and QuickTime.

export interface Box {
  type: string;
  /** Of its contents. */
  at: number;
  end: number;
  /** For a `uuid` box: its 32 hex digits. */
  uuid?: string;
}

/** The boxes between two offsets. A box that runs past its parent ends the walk. */
export async function* boxes(src: ByteSource, from: number, to: number): AsyncGenerator<Box> {
  let at = from;
  for (let i = 0; i < 4096 && at + 8 <= to; i++) {
    const h = await src.read(at, 32);
    if (h.length < 8) return;
    const v = view(h);
    let size = v.getUint32(0);
    let head = 8;
    const type = ascii(h, 4, 8);
    if (size === 1) {
      if (h.length < 16) return;
      size = v.getUint32(8) * 2 ** 32 + v.getUint32(12);
      head = 16;
    } else if (size === 0) size = to - at;
    if (size < head || at + size > to) {
      // A file cut short still has what came before; the last box is taken as far as it goes.
      if (size < head || type !== "mdat") return;
      size = to - at;
    }
    const box: Box = { type, at: at + head, end: at + size };
    if (type === "uuid" && h.length >= head + 16) {
      box.uuid = [...h.subarray(head, head + 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
      box.at += 16;
    }
    yield box;
    at += size;
  }
}

export async function child(src: ByteSource, parent: { at: number; end: number } | null | undefined, type: string, skip = 0): Promise<Box | null> {
  if (!parent) return null;
  for await (const b of boxes(src, parent.at + skip, parent.end)) if (b.type === type) return b;
  return null;
}

export async function descend(src: ByteSource, parent: Box | null, ...path: string[]): Promise<Box | null> {
  let b = parent;
  for (const type of path) b = await child(src, b, type);
  return b;
}

/** A box's contents, or null when it is larger than it has any reason to be. */
export async function content(src: ByteSource, b: Box | null, max = 4 * 1024 * 1024): Promise<Uint8Array | null> {
  if (!b || b.end - b.at > max) return null;
  const got = await src.read(b.at, b.end - b.at);
  return got.length === b.end - b.at ? got : null;
}
