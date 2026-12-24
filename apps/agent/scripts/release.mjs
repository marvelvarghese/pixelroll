// Builds the agent for every system, with checksums and, when there is a key,
// a signed list that running agents update from.
//
//   node apps/agent/scripts/release.mjs --version 1.2.3 [--out dir] [--base-url https://…/agent-v1.2.3] [--update-url https://…/latest.json]
//
// The same source and Go version give the same bytes, whoever builds them.
// Signing: AGENT_SIGNING_KEY is an Ed25519 private key in PEM (PKCS 8). Its
// public half is built into the programs, so a release made without a key can
// never update itself. Nothing is published here; the owner's workflow does that.
import { execFileSync } from "node:child_process";
import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const agent = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const arg = (name, fallback) => (process.argv.includes(`--${name}`) ? process.argv[process.argv.indexOf(`--${name}`) + 1] : fallback);
const version = arg("version", "");
if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) throw new Error("--version X.Y.Z");
const out = resolve(arg("out", join(agent, "dist/release")));
const baseUrl = arg("base-url", "");
const updateUrl = arg("update-url", "");
const pem = process.env.AGENT_SIGNING_KEY?.trim();
if (pem && !(baseUrl.startsWith("https://") && updateUrl.startsWith("https://"))) throw new Error("a signed release needs --base-url and --update-url, both https");

const key = pem ? createPrivateKey(pem) : null;
if (key && key.asymmetricKeyType !== "ed25519") throw new Error("AGENT_SIGNING_KEY is not an Ed25519 key");
// The raw 32 bytes are the end of the DER form.
const publicKey = key ? createPublicKey(key).export({ type: "spki", format: "der" }).subarray(-32).toString("base64") : "";
const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: agent, encoding: "utf8" }).trim();

const TARGETS = ["linux-amd64", "linux-arm64", "linux-arm-7", "darwin-amd64", "darwin-arm64", "windows-amd64", "windows-arm64"];
const pkg = "github.com/marvelvarghese/pixelroll/apps/agent/internal/version";
const set = { Version: version, Commit: commit, ...(key ? { UpdateURL: updateUrl, UpdateKey: publicKey } : {}) };
const ldflags = ["-s", "-w", "-buildid=", ...Object.entries(set).map(([k, v]) => `-X ${pkg}.${k}=${v}`)].join(" ");

mkdirSync(out, { recursive: true });
const artifacts = {};
const sums = [];
for (const t of TARGETS) {
  const [GOOS, GOARCH, GOARM = ""] = t.split("-");
  const file = `pixelroll-agent-${version}-${GOOS}-${GOARCH}${GOARM && `v${GOARM}`}${GOOS === "windows" ? ".exe" : ""}`;
  execFileSync("go", ["build", "-trimpath", "-buildvcs=false", "-ldflags", ldflags, "-o", join(out, file), "."], { cwd: agent, stdio: "inherit", env: { ...process.env, AGENT_SIGNING_KEY: "", CGO_ENABLED: "0", GOFLAGS: "-mod=readonly", GOOS, GOARCH, GOARM } });
  const sha256 = createHash("sha256").update(readFileSync(join(out, file))).digest("hex");
  artifacts[`${GOOS}-${GOARCH}`] = { url: `${baseUrl}/${file}`, sha256, size: statSync(join(out, file)).size };
  sums.push(`${sha256}  ${file}`);
}
// The programs say this themselves (`licenses`); here it can be read before one is run.
writeFileSync(join(out, "LICENSES.txt"), readFileSync(join(agent, "third-party.txt")));
writeFileSync(join(out, "SHA256SUMS"), `${sums.join("\n")}\n`);
if (key) {
  const manifest = Buffer.from(JSON.stringify({ schema: 1, version, artifacts }));
  writeFileSync(join(out, "latest.json"), manifest);
  writeFileSync(join(out, "latest.json.sig"), `${sign(null, manifest, key).toString("base64")}\n`);
}
console.log(`${sums.join("\n")}\n${key ? "signed; these programs update themselves" : "not signed: these programs do not update themselves"}`);
