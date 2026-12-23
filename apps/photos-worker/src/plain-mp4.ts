// An MP4 from outside, made fit to be shown to people who may see the video but
// not where it was taken. A file has many places for words about itself (`udta`,
// `meta`, `uuid`, at any level) and can carry a track of GPS readings, so what is
// kept is a list of what playing needs. Everything else is blanked in place,
// which leaves every offset in the file as it was.

const CONTAINERS = new Set(["moov", "trak", "mdia", "minf", "stbl", "edts", "dinf"]);
const KEPT = new Set([
  "ftyp", "mdat", "mvhd", "tkhd", "elst", "mdhd", "hdlr", "vmhd", "smhd", "nmhd", "dref",
  "stsd", "stts", "ctts", "cslg", "stsc", "stsz", "stz2", "stco", "co64", "stss", "stsh", "sdtp", "sbgp", "sgpd",
]);
const TRACKS = new Set(["vide", "soun"]);
const FREE = [0x66, 0x72, 0x65, 0x65];

/** Blanks what playing does not need. False for a file that is not whole, is in fragments, or has a track that is neither picture nor sound. */
export function makePlain(b: Uint8Array): boolean {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const type = (at: number) => String.fromCharCode(...b.subarray(at + 4, at + 8));
  let tracks = 0;

  const walk = (from: number, to: number): boolean => {
    for (let at = from; at < to; ) {
      if (at + 8 > to) return false;
      let size = v.getUint32(at);
      let head = 8;
      if (size === 1) {
        if (at + 16 > to) return false;
        size = Number(v.getBigUint64(at + 8));
        head = 16;
      } else if (size === 0) size = to - at;
      if (size < head || at + size > to) return false;
      const t = type(at);
      if (t === "moof" || t === "mvex") return false;
      if (CONTAINERS.has(t)) {
        if (!walk(at + head, at + size)) return false;
      } else if (t === "hdlr") {
        // After version, flags and a zero: who reads the track. A name follows, which is blanked.
        if (size < head + 24 || !TRACKS.has(String.fromCharCode(...b.subarray(at + head + 8, at + head + 12)))) return false;
        b.fill(0, at + head + 24, at + size);
        tracks++;
      } else if (!KEPT.has(t)) {
        b.set(FREE, at + 4);
        b.fill(0, at + head, at + size);
      }
      at += size;
    }
    return true;
  };
  return walk(0, b.byteLength) && tracks > 0;
}
