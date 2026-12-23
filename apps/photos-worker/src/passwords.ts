// Secrets of shared links: keys, passwords, and the pass a visitor gets for a
// password. Keys are kept as SHA-256, passwords as PBKDF2-SHA256.

const ITERATIONS = 100_000; // the most Workers allow
const enc = new TextEncoder();
const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const b64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** 256 random bits: not to be guessed, whatever the rate. */
export const newKey = (): string => b64url(crypto.getRandomValues(new Uint8Array(32)));
export const KEY_RE = /^[A-Za-z0-9_-]{43}$/;
export const sha256Hex = async (s: string): Promise<string> => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));

/** Without telling, by its time, where two strings differ. */
function sameText(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.min(a.length, b.length); i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function derive(password: string, saltHex: string, iterations: number): Promise<string> {
  const salt = Uint8Array.from(saltHex.match(/../g) ?? [], (x) => parseInt(x, 16));
  const key = await crypto.subtle.importKey("raw", enc.encode(password.normalize("NFC")), "PBKDF2", false, ["deriveBits"]);
  return hex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256));
}

/** `pbkdf2$<iterations>$<salt hex>$<hash hex>` */
export async function hashPassword(password: string): Promise<string> {
  const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
  return `pbkdf2$${ITERATIONS}$${salt}$${await derive(password, salt, ITERATIONS)}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [alg, iterations, salt, want] = stored.split("$");
  return alg === "pbkdf2" && Boolean(iterations && salt && want) && sameText(await derive(password, salt!, Number(iterations)), want!);
}

/**
 * A visitor's pass, in place of the password on every later request: until
 * when, signed with the link's stored password hash. Nothing is kept for it,
 * and a changed password ends every pass.
 */
async function sign(linkId: string, passwordHash: string, until: number): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(passwordHash), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`share-pass:${linkId}:${until}`))));
}
export const newPass = async (linkId: string, passwordHash: string, until: number): Promise<string> => `${until}.${await sign(linkId, passwordHash, until)}`;

const PASS_RE = /^(\d{13})\.([A-Za-z0-9_-]{43})$/;
export async function validPass(pass: string | null, linkId: string, passwordHash: string, now: number): Promise<boolean> {
  const m = PASS_RE.exec(pass ?? "");
  return Boolean(m && Number(m[1]) > now && sameText(await sign(linkId, passwordHash, Number(m[1])), m[2]!));
}
