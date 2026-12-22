// Only the edge, the console and the Immich gateway are public. The gateway is
// public so the Immich app can reach virtual servers (PX-18), and it takes the
// x-actor-* headers only on api-edge's binding hostname, never on its public
// address (pinned in tests/photos-worker/src/immich-servers.test.ts). A Worker
// joins PUBLIC only with the same guarantee. Every other Worker trusts the
// x-actor-* headers the edge sets, so a public workers.dev address on any of
// them lets a caller claim to be anyone (identity-worker's API-key admin
// routes would mint a key for whoever the headers name). This pins
// `workers_dev: false` in the environments that deploy (stage, prod) for
// every worker under apps/ except the public ones.
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(__filename), "..", "..", "..");
const PUBLIC = new Set(["api-edge", "web-console-next", "immich-gateway-worker"]);
const DEPLOYED_ENVS = ["stage", "prod"] as const;

/** JSONC → JSON: drops // and /* *\/ comments and trailing commas, never inside a string. */
function parseJsonc(raw: string): Record<string, unknown> {
  let out = "";
  let inString = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (inString) {
      out += ch;
      if (ch === "\\") out += raw[++i] ?? "";
      else if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch === "/" && raw[i + 1] === "/") {
      while (i < raw.length && raw[i] !== "\n") i++;
      out += "\n";
    } else if (ch === "/" && raw[i + 1] === "*") {
      i = raw.indexOf("*/", i + 2) + 1;
    } else {
      out += ch;
    }
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1")) as Record<string, unknown>;
}

/** A worker's committed config: the template the deploy renders, else a plain wrangler.jsonc. */
function configPath(worker: string): string | undefined {
  for (const file of ["wrangler.template.jsonc", "wrangler.jsonc"]) {
    const p = path.join(ROOT, "apps", worker, file);
    if (fs.existsSync(p)) return p;
  }
  return undefined;
}

const internalWorkers = fs
  .readdirSync(path.join(ROOT, "apps"))
  .filter((name) => !PUBLIC.has(name))
  .filter((name) => configPath(name) !== undefined);

describe("internal workers have no public workers.dev address", () => {
  it("finds the fleet", () => {
    expect(internalWorkers).toEqual(
      expect.arrayContaining(["identity-worker", "membership-worker", "policy-worker"]),
    );
  });

  it.each(internalWorkers)("%s sets workers_dev: false in stage and prod", (worker) => {
    const config = parseJsonc(fs.readFileSync(configPath(worker)!, "utf-8"));
    const envs = (config.env ?? {}) as Record<string, Record<string, unknown>>;
    for (const env of DEPLOYED_ENVS) {
      const block = envs[env];
      if (!block) continue; // a worker that does not deploy to this env
      const value = block.workers_dev ?? config.workers_dev;
      expect({ worker, env, workers_dev: value }).toEqual({ worker, env, workers_dev: false });
    }
  });
});
