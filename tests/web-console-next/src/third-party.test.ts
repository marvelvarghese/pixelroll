import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// The licence texts of what the console sends to a browser go along with it (PXO-5).
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

it("the console hands out the licence text of every package in its pages, and links to them", () => {
  // Fails with the command that brings it up to date.
  execFileSync(process.execPath, [path.join(root, "tooling/attribution/notices.mjs"), "--check", "console"], { stdio: ["ignore", "ignore", "pipe"] });
  const text = fs.readFileSync(path.join(root, "apps/web-console-next/public/third-party.txt"), "utf8");
  for (const s of ["react-dom, as part of next (MIT)", "lucide-react", "tailwindcss", "SIL OPEN FONT LICENSE", "GeoNames", "Carol M. Highsmith"]) expect(text).toContain(s);
  for (const f of ["components/shell/source-footer.tsx", "components/site/landing.tsx"]) expect(fs.readFileSync(path.join(root, "apps/web-console-next/src", f), "utf8")).toContain('href="/third-party.txt"');
});
