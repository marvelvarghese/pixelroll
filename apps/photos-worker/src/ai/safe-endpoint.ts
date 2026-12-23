// A model's address is typed in by a person and then called from our side, so
// it is checked before it is stored and again before every call (server-side
// request forgery). Only https to a public host name is allowed: no IP address
// in any spelling (the URL parser turns them all into one), no single-word or
// private-use name, no sign-in inside the address. Redirects are never followed
// (model-calls.ts), so a host cannot pass the check and then send us elsewhere.

const PRIVATE_SUFFIXES = ["localhost", "local", "internal", "intranet", "lan", "home", "corp", "private", "arpa", "onion"];
const NAME_RE = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

export type Endpoint = { ok: true; url: string; host: string } | { ok: false; problem: string };

export function safeEndpoint(raw: string): Endpoint {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return { ok: false, problem: "Must be an https address" };
  }
  if (u.protocol !== "https:") return { ok: false, problem: "Must start with https://" };
  if (u.username || u.password) return { ok: false, problem: "Must not contain a user name or password" };
  if (u.search || u.hash) return { ok: false, problem: "Must not contain ? or #" };
  if (u.hostname.startsWith("[") || /^[\d.]+$/.test(u.hostname)) return { ok: false, problem: "Must be a host name, not an IP address" };
  if (!NAME_RE.test(u.hostname) || PRIVATE_SUFFIXES.includes(u.hostname.split(".").at(-1)!)) return { ok: false, problem: "Must be a host name the internet can reach" };
  return { ok: true, url: `${u.origin}${u.pathname.replace(/\/+$/, "")}`, host: u.host };
}
