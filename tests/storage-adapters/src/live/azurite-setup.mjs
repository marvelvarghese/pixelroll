// Creates a container on a local Azurite and prints a SAS token for that
// container alone. Signed here without the adapter, so that the adapter's own
// signature is judged by Azurite only. For the storage conformance workflow.
//   node azurite-setup.mjs <blob service address> <account> <account key> <container>
import { createHmac } from "node:crypto";

const [, , url, account, key, container] = process.argv;
const version = "2021-12-02";
const hmac = (s) => createHmac("sha256", Buffer.from(key, "base64")).update(s, "utf8").digest("base64");

const date = new Date().toUTCString();
const path = `${new URL(url).pathname.replace(/\/+$/, "")}/${container}`;
const toSign = `PUT${"\n".repeat(12)}x-ms-date:${date}\nx-ms-version:${version}\n/${account}${path}\nrestype:container`;
const res = await fetch(`${url}/${container}?restype=container`, { method: "PUT", headers: { "x-ms-date": date, "x-ms-version": version, authorization: `SharedKey ${account}:${hmac(toSign)}` } });
if (res.status !== 201 && res.status !== 409) throw new Error(`creating the container answered ${res.status}`);

const sp = "racwdl";
const se = new Date(Date.now() + 60 * 60 * 1000).toISOString().replace(/\.\d+Z$/, "Z");
const sig = hmac([sp, "", se, `/blob/${account}/${container}`, "", "", "", version, "c", "", "", "", "", "", "", ""].join("\n"));
console.log(new URLSearchParams({ sv: version, sr: "c", sp, se, sig }).toString());
