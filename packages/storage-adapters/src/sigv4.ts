// AWS Signature Version 4 for S3-compatible APIs (R2, S3, B2, MinIO), with
// WebCrypto only. https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html

const enc = new TextEncoder();
const utf8 = (s: string): Uint8Array<ArrayBuffer> => new Uint8Array(enc.encode(s));

export function toHex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === "string" ? enc.encode(data) : new Uint8Array(data);
  return toHex(await crypto.subtle.digest("SHA-256", bytes));
}

async function hmac(key: ArrayBuffer | Uint8Array<ArrayBuffer>, data: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", k, utf8(data));
}

/** RFC 3986 encoding, as SigV4 wants it; `/` kept in paths. */
export function uriEncode(s: string, keepSlash: boolean): string {
  return [...enc.encode(s)]
    .map((b) => {
      const c = String.fromCharCode(b);
      if (/[A-Za-z0-9\-_.~]/.test(c) || (keepSlash && c === "/")) return c;
      return `%${b.toString(16).toUpperCase().padStart(2, "0")}`;
    })
    .join("");
}

export interface SignInput {
  method: string;
  url: URL;
  headers: Record<string, string>;
  payloadHash: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  service?: string;
  /** yyyymmddThhmmssZ */
  amzDate: string;
}

export function amzDateOf(d: Date): string {
  return d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

async function signature(input: Pick<SignInput, "method" | "url" | "payloadHash" | "secretAccessKey" | "region" | "amzDate"> & { headers: Record<string, string>; service: string }): Promise<{ scope: string; signedHeaders: string; signature: string }> {
  const { headers, service } = input;
  const date = input.amzDate.slice(0, 8);
  const names = Object.keys(headers).sort();
  const canonicalHeaders = names.map((n) => `${n}:${headers[n]}\n`).join("");
  const signedHeaders = names.join(";");
  const pairs: (readonly [string, string])[] = [];
  input.url.searchParams.forEach((v, k) => pairs.push([uriEncode(k, false), uriEncode(v, false)] as const));
  const query = pairs
    .sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
  const path = uriEncode(decodeURIComponent(input.url.pathname), true);
  const canonicalRequest = [input.method, path, query, canonicalHeaders, signedHeaders, input.payloadHash].join("\n");
  const scope = `${date}/${input.region}/${service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", input.amzDate, scope, await sha256Hex(canonicalRequest)].join("\n");
  let key = await hmac(utf8(`AWS4${input.secretAccessKey}`), date);
  key = await hmac(key, input.region);
  key = await hmac(key, service);
  key = await hmac(key, "aws4_request");
  return { scope, signedHeaders, signature: toHex(await hmac(key, stringToSign)) };
}

/** Returns the headers to send, `authorization` included. */
export async function signV4(input: SignInput): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    ...Object.fromEntries(Object.entries(input.headers).map(([k, v]) => [k.toLowerCase(), v.trim()])),
    host: input.url.host,
    "x-amz-date": input.amzDate,
    "x-amz-content-sha256": input.payloadHash,
  };
  const s = await signature({ ...input, headers, service: input.service ?? "s3" });
  return { ...headers, authorization: `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${s.scope}, SignedHeaders=${s.signedHeaders}, Signature=${s.signature}` };
}

/**
 * A presigned URL (query-string authentication): whoever holds it can make
 * this one request until it expires, with no credential. With `contentLength`,
 * only a body of exactly that size is taken.
 * https://docs.aws.amazon.com/AmazonS3/latest/API/sigv4-query-string-auth.html
 */
export async function presignV4(input: Omit<SignInput, "headers" | "payloadHash"> & { expiresIn: number; contentLength?: number }): Promise<string> {
  if (!Number.isInteger(input.expiresIn) || input.expiresIn < 1 || input.expiresIn > 604_800) throw new RangeError("expiresIn is 1 to 604800 seconds");
  const service = input.service ?? "s3";
  const url = new URL(input.url);
  url.searchParams.set("X-Amz-Algorithm", "AWS4-HMAC-SHA256");
  url.searchParams.set("X-Amz-Credential", `${input.accessKeyId}/${input.amzDate.slice(0, 8)}/${input.region}/${service}/aws4_request`);
  url.searchParams.set("X-Amz-Date", input.amzDate);
  url.searchParams.set("X-Amz-Expires", String(input.expiresIn));
  const headers = { ...(input.contentLength === undefined ? {} : { "content-length": String(input.contentLength) }), host: url.host };
  url.searchParams.set("X-Amz-SignedHeaders", Object.keys(headers).join(";"));
  const s = await signature({ ...input, url, headers, payloadHash: "UNSIGNED-PAYLOAD", service });
  url.searchParams.set("X-Amz-Signature", s.signature);
  return url.toString();
}
