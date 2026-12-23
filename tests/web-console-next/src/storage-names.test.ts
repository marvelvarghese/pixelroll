import { readFileSync } from "node:fs";
import { STORAGE_NAMES } from "@web-console-next/components/site/storage-names";

// The landing page may name only what the console's picker offers.
const offered = ["apps/storage-hub-worker/src/manifests.ts", "packages/storage-adapters/src/s3-presets.ts", "packages/storage-adapters/src/webdav-presets.ts"].map((f) => readFileSync(`../../${f}`, "utf8")).join("\n");

test("every storage service on the landing page is one the product offers", () => {
  // The last two are kinds: whatever speaks S3 or WebDAV.
  const names = STORAGE_NAMES.slice(0, -2);
  expect(names.length).toBeGreaterThan(0);
  for (const name of names) expect({ name, offered: offered.includes(`"${name}`) }).toEqual({ name, offered: true });
});

test("nothing says that a service was tried, or stands behind us", () => {
  expect(JSON.stringify(STORAGE_NAMES)).not.toMatch(/test|certif|partner|official|encrypt|agent/i);
});
