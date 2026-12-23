#!/usr/bin/env node
// What another release of Immich changes for a virtual server: the first step
// of moving the pin (specs/epics/pixelroll-immich-server/upgrade-playbook.md).
//
//   node tooling/immich/compare.mjs <pinned checkout> <other checkout> [--all]
//
// Prints Markdown. An operation counts when the gateway serves it or the other
// release's app calls it; `--all` lists the rest too.
import fs from "node:fs";
import path from "node:path";

const all = process.argv.includes("--all");
const [oldDir, newDir] = process.argv.slice(2).filter((a) => a !== "--all");
if (!newDir) {
  console.error("usage: compare.mjs <pinned checkout> <other checkout> [--all]");
  process.exit(2);
}
const specOf = (dir) => JSON.parse(fs.readFileSync(path.join(dir, "open-api/immich-openapi-specs.json"), "utf8"));
const filesIn = (dir, end) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).filter((f) => String(f).endsWith(end)).map((f) => path.join(dir, String(f))) : []);

/** Every field below a schema as `path: type`, with `?` for one that may be missing. */
function fields(spec, schema, at = "", out = new Map(), open = []) {
  if (!schema) return out;
  if (schema.$ref) {
    const name = schema.$ref.split("/").pop();
    if (open.includes(name)) return out.set(at, name);
    return fields(spec, spec.components.schemas[name], at, out, [...open, name]);
  }
  const parts = schema.allOf ?? schema.anyOf ?? schema.oneOf;
  if (parts) {
    for (const p of parts) fields(spec, p, at, out, open);
    return out;
  }
  if (schema.type === "array") return fields(spec, schema.items, `${at}[]`, out, open);
  if (schema.properties) {
    for (const [k, v] of Object.entries(schema.properties)) fields(spec, v, `${at}${at ? "." : ""}${k}${(schema.required ?? []).includes(k) ? "" : "?"}`, out, open);
    return out;
  }
  // 3.0 says `nullable`, 3.1 a list of types.
  const types = [schema.type ?? "any"].flat();
  const type = [types.filter((t) => t !== "null").join("|") || "null", schema.format, (schema.nullable || (types.length > 1 && types.includes("null"))) && "or null", schema.enum && `(${[...schema.enum].sort().join("|")})`].filter(Boolean).join(" ");
  return out.set(at, out.has(at) ? `${out.get(at)} or ${type}` : type);
}

/** What went and came between two lists of fields. A field that only became required, or stopped, is said once. */
function changes(a, b) {
  const bare = (m) => new Map([...m].map(([k, v]) => [k.replaceAll("?", ""), { k, v }]));
  const [x, y] = [bare(a), bare(b)];
  const out = [];
  for (const [k, { k: full, v }] of x) {
    const now = y.get(k);
    if (!now) out.push(`− \`${k || "body"}\``);
    else if (now.v !== v) out.push(`\`${k || "body"}\`: ${v.length + now.v.length > 160 ? listed(v, now.v) : `${v} → ${now.v}`}`);
    else if (now.k !== full) out.push(`\`${k}\` ${now.k.endsWith("?") ? "may be missing" : "is always there"}`);
  }
  for (const [k, { k: full, v }] of y) if (!x.has(k)) out.push(`+ \`${full || "body"}\` (${v.slice(0, 60)})`);
  return out;
}
const listed = (a, b) => {
  const [x, y] = [a, b].map((s) => new Set(s.replace(/^[^(]*\(|\)[^)]*$/g, "").split("|")));
  return [...[...x].filter((v) => !y.has(v)).map((v) => `− ${v}`), ...[...y].filter((v) => !x.has(v)).map((v) => `+ ${v}`)].join(", ") || "other types";
};

function operations(spec) {
  const out = new Map();
  for (const [p, methods] of Object.entries(spec.paths))
    for (const [m, op] of Object.entries(methods)) {
      const ok = Object.entries(op.responses).find(([s]) => /^2/.test(s)) ?? ["200", {}];
      const body = Object.values(op.requestBody?.content ?? {})[0]?.schema;
      const params = new Map((op.parameters ?? []).flatMap((x) => [...fields(spec, x.schema, `${x.in} ${x.name}${x.required ? "" : "?"}`)]));
      out.set(`${m.toUpperCase()} ${p}`, { id: op.operationId, need: op["x-immich-permission"] ?? "", admin: Boolean(op["x-immich-admin-only"]), status: ok[0], asks: new Map([...params, ...fields(spec, body)]), answers: fields(spec, Object.values(ok[1].content ?? {})[0]?.schema) });
    }
  return out;
}

const [oldSpec, newSpec] = [specOf(oldDir), specOf(newDir)];
const [before, after] = [operations(oldSpec), operations(newSpec)];
const gateway = filesIn(path.resolve(import.meta.dirname, "../../apps/immich-gateway-worker/src/immich"), ".ts").map((f) => fs.readFileSync(f, "utf8")).join("\n");
const served = new Set([...gateway.matchAll(/\bon\(\s*"([A-Z]+)",\s*"([^"]+)"/g)].map((m) => `${m[1]} ${m[2]}`));
const app = filesIn(path.join(newDir, "mobile/lib"), ".dart").filter((f) => !f.includes("openapi")).map((f) => fs.readFileSync(f, "utf8")).join("\n");
const called = new Set([...app.matchAll(/\.(\w+)\s*\(/g)].map((m) => m[1]));
const mark = (op, id) => [served.has(op) && "served", called.has(id) && "called by the app"].filter(Boolean).join(", ");

const lines = [];
const say = (...x) => lines.push(...x);
const section = (title, rows) => say("", `## ${title}`, "", ...(rows.length ? rows : ["Nothing."]));

const gone = [...before].filter(([k]) => !after.has(k));
const added = [...after].filter(([k]) => !before.has(k));
say(`# Immich ${JSON.parse(fs.readFileSync(path.join(oldDir, "server/package.json"), "utf8")).version} → ${JSON.parse(fs.readFileSync(path.join(newDir, "server/package.json"), "utf8")).version}`, "", `${before.size} operations → ${after.size}: ${gone.length} gone, ${added.length} new.`);
const row = ([k, op]) => `- \`${k}\`${mark(k, op.id) ? ` **(${mark(k, op.id)})**` : ""}`;
const counts = ([k, op]) => all || served.has(k) || called.has(op.id);
section("Operations gone", gone.filter(counts).map(row));
section("New operations the app calls", added.filter(([, op]) => all || called.has(op.id)).map(row));

section("Called by the app, and not served", [...after].filter(([k, op]) => called.has(op.id) && !served.has(k)).map(([k]) => `- \`${k}\`${before.has(k) ? "" : " (new)"}`));

const rows = [];
let quiet = 0;
for (const [k, a] of before) {
  const b = after.get(k);
  if (!b) continue;
  const said = [
    ...(a.need !== b.need ? [`permission ${a.need || "none"} → ${b.need || "none"}`] : []), ...(a.admin !== b.admin ? [b.admin ? "for admins only" : "for anyone"] : []), ...(a.status !== b.status ? [`status ${a.status} → ${b.status}`] : []),
    ...changes(a.asks, b.asks).map((c) => `asks: ${c}`), ...changes(a.answers, b.answers).map((c) => `answers: ${c}`),
  ];
  if (!said.length) continue;
  if (counts([k, b])) rows.push(row([k, b]), ...said.slice(0, 25).map((s) => `  - ${s}`), ...(said.length > 25 ? [`  - and ${said.length - 25} more`] : []));
  else quiet++;
}
section("Operations that changed", rows);
if (quiet) say("", `${quiet} more changed that are neither served nor called.`);

const sync = [];
for (const name of ["SyncRequestType", "SyncEntityType"]) {
  const [a, b] = [oldSpec, newSpec].map((s) => new Set(s.components.schemas[name]?.enum ?? []));
  for (const t of a) if (!b.has(t)) sync.push(`- − \`${t}\` (${name})`);
  for (const t of b) if (!a.has(t)) sync.push(`- + \`${t}\` (${name})`);
}
for (const name of Object.keys(oldSpec.components.schemas).filter((n) => /^Sync.*V\d+$/.test(n))) {
  const now = newSpec.components.schemas[name];
  if (!now) continue;
  const c = changes(fields(oldSpec, oldSpec.components.schemas[name]), fields(newSpec, now));
  if (c.length) sync.push(`- \`${name}\`: ${c.join("; ")}`);
}
section("Sync", sync);

const [pa, pb] = [oldSpec, newSpec].map((s) => new Set(s.components.schemas.Permission?.enum ?? []));
section("Permissions of API keys", [...[...pa].filter((p) => !pb.has(p)).map((p) => `- − \`${p}\``), ...[...pb].filter((p) => !pa.has(p)).map((p) => `- + \`${p}\``)]);

// Code of the app that this gateway was written against, and has to be read again when it changes.
const READ = [/sync_stream\.(service|repository)\.dart$/, /sync_api\.repository\.dart$/, /version_compatibility\.dart$/, /error_handler\.dart$/, /login_form\.dart$/, /services\/(api|auth)\.service\.dart$/, /auth_guard\.dart$/, /upload\.(service|repository)\.dart$/, /server_info\.provider\.dart$/];
const code = (dir) => new Map(filesIn(path.join(dir, "mobile/lib"), ".dart").filter((f) => READ.some((r) => r.test(f))).map((f) => [path.relative(dir, f), fs.readFileSync(f, "utf8")]));
const [ca, cb] = [code(oldDir), code(newDir)];
section("Code of the app to read again", [...new Set([...ca.keys(), ...cb.keys()])].sort().filter((f) => ca.get(f) !== cb.get(f)).map((f) => `- \`${f}\`${!cb.has(f) ? " is gone" : !ca.has(f) ? " is new" : ""}`));
console.log(lines.join("\n"));
