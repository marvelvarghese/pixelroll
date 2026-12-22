// PixelRoll ids on the Immich wire (PX-6). The pinned Immich app types every
// id as a UUID; PixelRoll ids are `<prefix>_<ULID>` (design §1). A ULID and a
// UUID are both 128 bits, so the gateway shows the UUID with the ULID's 16
// bytes and maps it back without a lookup. The prefix is not on the wire: the
// caller knows it from the route (an asset id on /assets/{id} is `ast_`).

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const ULID_RE = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ID_RE = /^([a-z]{3})_([0-9A-HJKMNP-TV-Z]{26})$/;

function ulidToBytes(ulid: string): Uint8Array {
  let n = 0n;
  for (const c of ulid) n = (n << 5n) | BigInt(CROCKFORD.indexOf(c));
  const out = new Uint8Array(16);
  for (let i = 15; i >= 0; i--) {
    out[i] = Number(n & 0xffn);
    n >>= 8n;
  }
  return out;
}

function bytesToUlid(bytes: Uint8Array): string {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let s = "";
  for (let i = 0; i < 26; i++) {
    s = CROCKFORD[Number(n & 31n)]! + s;
    n >>= 5n;
  }
  return s;
}

/** `ast_01J…` → `0193…-…` (lowercase, hyphenated). */
export function toImmichId(id: string): string {
  const m = ID_RE.exec(id);
  if (!m || !ULID_RE.test(m[2]!)) throw new Error(`not a PixelRoll id: ${id}`);
  const hex = [...ulidToBytes(m[2]!)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** `0193…` + `ast` → `ast_01J…`. Returns null for anything that is not a UUID. */
export function fromImmichId(uuid: string, prefix: string): string | null {
  const u = uuid.toLowerCase();
  if (!UUID_RE.test(u) || !/^[a-z]{3}$/.test(prefix)) return null;
  const hex = u.replace(/-/g, "");
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return `${prefix}_${bytesToUlid(bytes)}`;
}
