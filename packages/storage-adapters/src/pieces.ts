import { heldFrom, partCount, partSize, type OpenUpload, type ResumableUploads } from "./resumable.js";
import { AdapterError, type StorageAdapter } from "./types.js";

// Uploads in parts for storage that takes a file only in one go: plain WebDAV,
// where a standard way to write a part of a file does not exist, and pCloud,
// which documents none. Each part is a file of its own under `.pixelroll/uploads/`
// until all are there; then they are read back in order and written as one.
// Every byte travels three times, which is the price of being able to go on.

const PIECE = 8 * 1024 * 1024;
/** Putting it together is one request that cannot go on after a break, and has to fit in one alarm. */
export const PIECES_MAX_BYTES = 2 * 1024 ** 3;

export const PIECES_ROOT = ".pixelroll/uploads";

/** `dropFolder` takes away a folder of ours with all that is in it; one that is not there is no error. */
export function inPieces(a: StorageAdapter, dropFolder: (dir: string) => Promise<void>, maxBytes = PIECES_MAX_BYTES): ResumableUploads {
  const dir = (u: OpenUpload) => `${PIECES_ROOT}/${u.ref.pieces}`;
  const name = (u: OpenUpload, n: number) => `${dir(u)}/${String(n).padStart(5, "0")}`;

  /** The whole pieces that are there: number to path. */
  const pieces = async (u: OpenUpload): Promise<Map<number, string>> => {
    const found = new Map<number, string>();
    let cursor: string | null = null;
    do {
      const page = await a.list({ prefix: `${dir(u)}/`, cursor });
      for (const e of page.entries) {
        const n = Number(e.name.slice(dir(u).length + 1));
        if (Number.isInteger(n) && n >= 1 && n <= partCount(u) && e.sizeBytes === partSize(u, n)) found.set(n, e.path);
      }
      cursor = page.cursor;
    } while (cursor);
    return found;
  };

  const published = async (u: OpenUpload) => {
    const o = await a.find(u.key);
    return o?.sizeBytes === u.sizeBytes ? o : null;
  };

  return {
    maxBytes,
    open: async (key, opts) => ({ key, sizeBytes: opts.sizeBytes, contentType: opts.contentType, partBytes: PIECE, ref: { pieces: crypto.randomUUID() } }),
    append: async (u, offset, part) => {
      await a.put(name(u, offset / u.partBytes + 1), part, "application/octet-stream");
      return u;
    },
    held: async (u) => {
      const have = await pieces(u);
      if (have.size) return { ...heldFrom(u, have.keys()), parts: null };
      return { bytes: (await published(u)) ? u.sizeBytes : 0, parts: null };
    },
    finish: async (u) => {
      const have = await pieces(u);
      if (have.size === partCount(u)) {
        const session = u.sizeBytes > PIECE && a.startUpload ? await a.startUpload(u.key, { sizeBytes: u.sizeBytes, contentType: u.contentType, scratch: `${dir(u)}/whole`, ...(u.exclusive ? { exclusive: true } : {}) }) : null;
        try {
          for (let n = 1; n <= partCount(u); n++) {
            const res = await a.get(have.get(n)!);
            const bytes = res && new Uint8Array(await res.arrayBuffer());
            if (bytes?.byteLength !== partSize(u, n)) throw new AdapterError(a.provider, 502, `piece ${n} came back with ${bytes?.byteLength ?? 0} bytes`, { code: "unavailable" });
            if (session) for (let at = 0; at < bytes.byteLength; at += session.partBytes) await session.write(bytes.subarray(at, at + session.partBytes));
            else await a.put(u.key, bytes, u.contentType, u.exclusive ? { exclusive: true } : {});
          }
          await session?.complete();
        } catch (err) {
          await session?.abort().catch(() => undefined);
          throw err;
        }
      }
      const o = await published(u);
      if (!o) throw new AdapterError(a.provider, 400, `the storage holds ${have.size} of ${partCount(u)} pieces`, { code: "invalid" });
      // Only once the file is there; what stays behind is in nobody's way.
      await dropFolder(dir(u)).catch(() => undefined);
      return o;
    },
    cancel: async (u) => {
      await dropFolder(dir(u));
      const o = u.exclusive ? null : await a.find(u.key);
      if (o) await a.delete(o.path);
    },
  };
}
