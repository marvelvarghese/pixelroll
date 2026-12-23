// Ids are <prefix>_<ULID> (design §1): 48 bits of milliseconds, 80 random
// bits, Crockford base32. Sortable by creation time.

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export function ulid(now = Date.now(), random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  let t = now;
  let time = "";
  for (let i = 0; i < 10; i++) {
    time = CROCKFORD[t % 32]! + time;
    t = Math.floor(t / 32);
  }
  const r = random(10);
  let bits = 0n;
  for (const b of r) bits = (bits << 8n) | BigInt(b);
  let rand = "";
  for (let i = 0; i < 16; i++) {
    rand = CROCKFORD[Number(bits & 31n)]! + rand;
    bits >>= 5n;
  }
  return time + rand;
}

export type IdPrefix = "ten" | "lib" | "ast" | "drv" | "rep" | "alb" | "chg" | "con" | "pol" | "plc" | "trf" | "fil" | "ims" | "iss" | "iak" | "iap" | "scr" | "prb" | "act" | "shl" | "tag" | "stk" | "fdl" | "aic" | "air" | "fac" | "per" | "ups" | "cam" | "imp" | "rbl" | "bin" | "shd" | "agt";

export function newId(prefix: IdPrefix, now?: number): string {
  return `${prefix}_${ulid(now)}`;
}

/** "YYYY-MM" of an epoch-ms instant, in UTC. */
export function bucketOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 7);
}
