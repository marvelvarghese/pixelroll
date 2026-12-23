import { readFileSync } from "node:fs";
import { STORAGE_KINDS } from "@web-console-next/components/site/storage-names";

// The landing page may name only what the console's picker offers.
const manifests = readFileSync("../../apps/storage-hub-worker/src/manifests.ts", "utf8");

test("every storage service on the landing page is one the product offers", () => {
  const names = STORAGE_KINDS.flatMap((k) => k.names);
  expect(names.length).toBeGreaterThan(0);
  for (const name of names) expect({ name, offered: manifests.includes(`"${name}`) }).toEqual({ name, offered: true });
});

test("nothing says that a service was tried, or stands behind us", () => {
  expect(JSON.stringify(STORAGE_KINDS)).not.toMatch(/test|certif|partner|official|encrypt|agent/i);
});
