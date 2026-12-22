// A small JSON-schema validator for the OpenAPI 3 subset Immich's spec uses:
// type (with "null" in arrays), nullable, required, properties,
// additionalProperties (ignored: Immich allows extra keys), items, enum,
// allOf, anyOf, oneOf, $ref (#/components/schemas/<name>), format (date-time
// and uuid checked). No dependencies. Returns a list of problems.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function typeOf(v) {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  if (Number.isInteger(v)) return "integer";
  return typeof v;
}

function typeMatches(want, v) {
  const got = typeOf(v);
  if (want === got) return true;
  if (want === "number" && got === "integer") return true;
  return false;
}

export function validate(schemas, schema, value, path = "$") {
  const problems = [];
  const go = (s, v, p) => {
    if (!s || typeof s !== "object") return;
    if (s.$ref) {
      const name = s.$ref.split("/").pop();
      const target = schemas[name];
      if (!target) return problems.push(`${p}: unknown schema ${name}`);
      return go(target, v, p);
    }
    if (s.allOf) return s.allOf.forEach((x) => go(x, v, p));
    if (s.anyOf || s.oneOf) {
      const alts = s.anyOf ?? s.oneOf;
      const ok = alts.some((alt) => validate(schemas, alt, v, p).length === 0);
      if (!ok && !(v === null && s.nullable)) problems.push(`${p}: matches none of ${alts.length} alternatives`);
      return;
    }
    if (v === null) {
      const types = Array.isArray(s.type) ? s.type : s.type ? [s.type] : [];
      if (s.nullable || types.includes("null") || (!s.type && !s.properties && !s.enum)) return;
      return problems.push(`${p}: null where ${types.join("|") || "a value"} is required`);
    }
    if (s.type) {
      const types = (Array.isArray(s.type) ? s.type : [s.type]).filter((t) => t !== "null");
      if (!types.some((t) => typeMatches(t, v))) return problems.push(`${p}: ${typeOf(v)} where ${types.join("|")} is required`);
    }
    if (s.enum && !s.enum.includes(v)) problems.push(`${p}: ${JSON.stringify(v)} not in ${JSON.stringify(s.enum)}`);
    if (typeof v === "string" && s.format === "uuid" && !UUID_RE.test(v)) problems.push(`${p}: not a uuid`);
    if (typeof v === "string" && s.format === "date-time" && Number.isNaN(Date.parse(v))) problems.push(`${p}: not a date-time`);
    if (Array.isArray(v) && s.items) v.forEach((x, i) => go(s.items, x, `${p}[${i}]`));
    if (typeOf(v) === "object") {
      for (const k of s.required ?? []) if (!(k in v)) problems.push(`${p}.${k}: missing`);
      for (const [k, ps] of Object.entries(s.properties ?? {})) if (k in v && v[k] !== undefined) go(ps, v[k], `${p}.${k}`);
    }
  };
  go(schema, value, path);
  return problems;
}
