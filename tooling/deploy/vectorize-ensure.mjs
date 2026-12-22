#!/usr/bin/env node
// Ensures the Vectorize indexes a Worker binds to exist, with their metadata
// indexes, before it deploys (zero-dependency). Cloudflare refuses a deploy
// whose vectorize binding names a missing index, and a metadata index only
// filters vectors inserted after it exists, so both are created first.
//
//   node tooling/deploy/vectorize-ensure.mjs --config wrangler.template.jsonc
//   node tooling/deploy/vectorize-ensure.mjs --config wrangler.template.jsonc --env stage --list
//
// Reads the environment's `vectorize` bindings from the config. Each binding
// may carry `"x_dimensions"`, `"x_metric"` and `"x_metadata_indexes"` (an
// array of {property, type}); wrangler ignores unknown `x_` keys.
// Environment: --env or ORUN_ENVIRONMENT; CLOUDFLARE_ACCOUNT_ID and
// CLOUDFLARE_API_TOKEN as the deploy step has them.

import * as fs from "node:fs";
import { parseJsonc } from "./fleet-stubs.mjs";

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : fallback;
}

export function vectorizeBindings(config, env) {
  const section = config.env?.[env] ?? {};
  return (section.vectorize ?? []).map((b) => ({
    name: b.index_name,
    dimensions: b.x_dimensions,
    metric: b.x_metric ?? "cosine",
    metadataIndexes: b.x_metadata_indexes ?? [],
  }));
}

async function main() {
  const env = arg("--env", process.env.ORUN_ENVIRONMENT || "");
  const configPath = arg("--config", "wrangler.template.jsonc");
  const indexes = vectorizeBindings(parseJsonc(fs.readFileSync(configPath, "utf8")), env);
  if (process.argv.includes("--list")) {
    console.log(JSON.stringify(indexes, null, 2));
    return;
  }
  if (indexes.length === 0) {
    console.log(`vectorize-ensure: no vectorize bindings for env "${env}"`);
    return;
  }
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (!account || !token) {
    console.error("vectorize-ensure: CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are required");
    process.exit(1);
  }
  const base = (process.env.CLOUDFLARE_API_BASE_URL || "https://api.cloudflare.com/client/v4").replace(/\/$/, "");
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const v2 = `${base}/accounts/${account}/vectorize/v2/indexes`;

  for (const idx of indexes) {
    if (!idx.name || !idx.dimensions) {
      console.error(`vectorize-ensure: binding ${idx.name ?? "?"} needs index_name and x_dimensions`);
      process.exit(1);
    }
    const get = await fetch(`${v2}/${encodeURIComponent(idx.name)}`, { headers });
    if (get.status === 404 || (await get.clone().json().catch(() => ({})))?.errors?.some?.((e) => e.code === 3000)) {
      const res = await fetch(v2, {
        method: "POST",
        headers,
        body: JSON.stringify({ name: idx.name, config: { dimensions: idx.dimensions, metric: idx.metric } }),
      });
      if (!res.ok) {
        console.error(`vectorize-ensure: create ${idx.name} failed: HTTP ${res.status} ${await res.text()}`);
        process.exit(1);
      }
      console.log(`vectorize-ensure: created ${idx.name} (${idx.dimensions} dims, ${idx.metric})`);
    } else if (!get.ok) {
      console.error(`vectorize-ensure: read ${idx.name} failed: HTTP ${get.status} ${await get.text()}`);
      process.exit(1);
    } else {
      console.log(`vectorize-ensure: ${idx.name} exists`);
    }
    const listed = await fetch(`${v2}/${encodeURIComponent(idx.name)}/metadata_index/list`, { headers });
    const have = new Set(((await listed.json().catch(() => ({})))?.result?.metadataIndexes ?? []).map((m) => m.propertyName));
    for (const m of idx.metadataIndexes) {
      if (have.has(m.property)) continue;
      const res = await fetch(`${v2}/${encodeURIComponent(idx.name)}/metadata_index/create`, {
        method: "POST",
        headers,
        body: JSON.stringify({ propertyName: m.property, indexType: m.type }),
      });
      if (!res.ok) {
        console.error(`vectorize-ensure: metadata index ${idx.name}.${m.property} failed: HTTP ${res.status} ${await res.text()}`);
        process.exit(1);
      }
      console.log(`vectorize-ensure: metadata index ${idx.name}.${m.property} (${m.type}) created`);
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(`vectorize-ensure: ${err?.stack ?? err}`);
    process.exit(1);
  });
}
