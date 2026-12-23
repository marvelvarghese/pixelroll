// Runs a Go step for turbo: build, typecheck (vet), lint (gofmt) or test.
// The agent is the one part of this repository that needs Go. Someone working
// on another part may not have it, so without Go the step says so and passes;
// in CI a missing Go is an error.
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const cwd = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const step = process.argv[2];
const env = { ...process.env, CGO_ENABLED: "0", GOFLAGS: "-mod=readonly" };
const run = (...args) => spawnSync(args[0], args.slice(1), { cwd, env, stdio: "inherit" }).status ?? 1;

if (spawnSync("go", ["version"]).status !== 0) {
  console.log(`agent: Go is not installed, so "${step}" did not run.`);
  process.exit(process.env.CI ? 1 : 0);
}
if (step === "build") process.exit(run("go", "build", "-trimpath", "-o", "dist/", "."));
// The other systems are compiled too: a mistake there would otherwise show only at a release.
if (step === "typecheck") {
  for (const GOOS of ["linux", "darwin", "windows"]) {
    env.GOOS = GOOS;
    const status = run("go", "vet", "./...");
    if (status) process.exit(status);
  }
  process.exit(0);
}
if (step === "lint") {
  const out = spawnSync("gofmt", ["-l", "."], { cwd, encoding: "utf8" });
  if (out.stdout) console.error(`gofmt would change:\n${out.stdout}`);
  process.exit(out.status || (out.stdout ? 1 : 0));
}
if (step === "test") process.exit(run("go", "test", "./..."));
console.error(`unknown step ${step}`);
process.exit(2);
