// The little XML S3, WebDAV and Azure answers need: elements by local name,
// whatever their namespace prefix. Not a general parser: these documents hold
// no CDATA, comments or same-named nesting where it is used.

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (all, e: string) => {
    if (e[0] === "#") return String.fromCodePoint(e[1] === "x" ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
    return ENTITIES[e] ?? all;
  });
}

const PREFIX = "(?:[A-Za-z_][\\w.-]*:)?";

/** The inner XML of every element with this local name. */
export function elements(xml: string, local: string): string[] {
  const re = new RegExp(`<${PREFIX}${local}(?:\\s[^>]*?)?(?:/>|>([\\s\\S]*?)</${PREFIX}${local}\\s*>)`, "g");
  return [...xml.matchAll(re)].map((m) => m[1] ?? "");
}

/** The decoded text of the first element with this local name; null when absent. */
export function text(xml: string, local: string): string | null {
  const first = elements(xml, local)[0];
  return first === undefined ? null : decodeEntities(first.trim());
}
