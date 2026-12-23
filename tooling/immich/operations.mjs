#!/usr/bin/env node
// Writes packages/contracts/src/immich-operations.ts from a checkout of Immich
// at the pinned tag (packages/contracts/immich/PINNED.md): every operation of
// its API with the permission it needs, who may call it and its success status.
//
//   node tooling/immich/operations.mjs <checkout> [--check]
//
// `--check` writes nothing and fails when the file is not what would be written.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const [from, flag] = process.argv.slice(2);
if (!from) {
  console.error("usage: operations.mjs <immich checkout> [--check]");
  process.exit(2);
}
const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../packages/contracts/src/immich-operations.ts");
const spec = JSON.parse(fs.readFileSync(path.join(from, "open-api/immich-openapi-specs.json"), "utf8"));
const commit = execFileSync("git", ["-C", from, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();

// The spec does not tell "any key" (`permission: false`) from "a key for
// everything" (none given). These are the first kind; anything else without a
// permission is taken for the second, which refuses more.
const ANY_KEY = new Set(["GET /api-keys/me", "POST /auth/validateToken", "GET /workflows/triggers", "POST /passkeys/registration/start", "POST /passkeys/registration/finish"]);

const lines = [];
for (const [p, methods] of Object.entries(spec.paths).sort(([a], [b]) => (a < b ? -1 : 1))) {
  for (const [m, op] of Object.entries(methods).sort(([a], [b]) => (a < b ? -1 : 1))) {
    const key = `${m.toUpperCase()} ${p}`;
    const open = !(op.security ?? []).length;
    const status = Number(Object.keys(op.responses).find((s) => /^2/.test(s)) ?? 200);
    const need = open ? "public" : (op["x-immich-permission"] ?? (ANY_KEY.has(key) ? "any" : "all"));
    const flags = [op["x-immich-admin-only"] && "admin: true", (op.parameters ?? []).some((x) => x.name === "key" && x.in === "query") && "link: true"].filter(Boolean);
    lines.push(`  ${JSON.stringify(key)}: { need: ${JSON.stringify(need)}, status: ${status}${flags.map((f) => `, ${f}`).join("")} },`);
  }
}
const permissions = spec.components.schemas.Permission.enum;
const text = `// Ported from immich-app/immich open-api/immich-openapi-specs.json @ ${commit} (AGPL-3.0)
// Written by tooling/immich/operations.mjs; do not edit.

export interface ImmichOperation {
  /** An API key's permission; \`any\` key will do; \`all\`: only a key for everything; \`public\`: no sign-in. */
  need: string;
  /** What it answers when all is well. */
  status: number;
  /** For the server's admins only. */
  admin?: true;
  /** A shared link's key opens it too. */
  link?: true;
}

/** By \`METHOD /path/{id}\`. */
export const IMMICH_OPERATIONS: Readonly<Record<string, ImmichOperation>> = {
${lines.join("\n")}
};

export const IMMICH_PERMISSIONS: readonly string[] = [
${permissions.map((p) => `  ${JSON.stringify(p)},`).join("\n")}
];
`;
if (flag === "--check") {
  if (fs.readFileSync(OUT, "utf8") !== text) {
    console.error(`${path.relative(process.cwd(), OUT)} is not what this checkout gives; run operations.mjs without --check`);
    process.exit(1);
  }
} else fs.writeFileSync(OUT, text);
console.log(`${lines.length} operations, ${permissions.length} permissions`);
