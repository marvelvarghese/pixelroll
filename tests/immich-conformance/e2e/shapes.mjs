#!/usr/bin/env node
// Every line of a full sync, against the pinned OpenAPI spec (PXK-11). Upstream
// has no API test for sync, and its app cannot read a line with a field missing.
//
//   node e2e/shapes.mjs <immich checkout>
import fs from "node:fs";
import path from "node:path";
import { validate } from "../validate.mjs";
import { boot } from "./boot.mjs";

const [checkout] = process.argv.slice(2);
const { components } = JSON.parse(fs.readFileSync(path.join(checkout, "open-api/immich-openapi-specs.json"), "utf8"));
const enumOf = (name) => components.schemas[name].enum;
/** The schema of a line's data. A few types of line share one. */
const SHAPE = { AssetV2: "SyncAssetV2", PartnerAssetV2: "SyncAssetV2", AlbumAssetCreateV2: "SyncAssetV2", PartnerAssetDeleteV1: "SyncAssetDeleteV1", PartnerAssetExifV1: "SyncAssetExifV1", AlbumAssetExifCreateV1: "SyncAssetExifV1", MemoryToAssetV1: "SyncMemoryAssetV1", MemoryToAssetV2: "SyncMemoryAssetV1", MemoryToAssetDeleteV1: "SyncMemoryAssetDeleteV1" };
const NEVER = new Set(["SyncResetV1", "MemoryToAssetDeleteV1"]);

const { url, stop } = await boot(2399);
const call = async (method, p, token, body) => {
  const form = body instanceof FormData;
  const res = await fetch(`${url}/api${p}`, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body && !form ? { "content-type": "application/json" } : {}) }, ...(body ? { body: form ? body : JSON.stringify(body) } : {}) });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${p}: ${res.status} ${text.slice(0, 200)}`);
  return p === "/sync/stream" ? text.trim().split("\n").map((l) => JSON.parse(l)) : text && JSON.parse(text);
};
let code = 1;
try {
  const user = async (n, first) => {
    const who = { email: `${n}@example.com`, password: "password", name: n };
    const made = first ? await call("POST", "/auth/admin-sign-up", null, who) : await call("POST", "/admin/users", null, who);
    return { id: made.id, token: (await call("POST", "/auth/login", null, who)).accessToken };
  };
  const [a, b] = [await user("a", true), await user("b")];
  const photos = fs.readdirSync(path.join(checkout, "e2e/test-assets/albums/nature")).filter((f) => f.endsWith(".jpg"));
  const back = new Date();
  back.setUTCFullYear(back.getUTCFullYear() - 1);
  const add = async (u, n) => {
    const f = new FormData();
    f.set("assetData", new File([fs.readFileSync(path.join(checkout, "e2e/test-assets/albums/nature", photos[n]))], photos[n], { type: "image/jpeg" }));
    for (const k of ["fileCreatedAt", "fileModifiedAt"]) f.set(k, back.toISOString());
    return (await call("POST", "/assets", u.token, f)).id;
  };
  const mine = [await add(a, 0), await add(a, 1), await add(a, 2), await add(a, 3)];
  const theirs = [await add(b, 4), await add(b, 5), await add(b, 6)];
  await fetch(`${url}/__test/events?since=now`); // the pipeline has run
  await call("PUT", "/assets", a.token, { ids: mine, dateTimeOriginal: back.toISOString(), latitude: 27.7172, longitude: 85.324, description: "Trek", rating: 4 });
  // Someone in two photos, one of which is deleted below.
  const person = await call("POST", "/people", a.token, { name: "p" });
  for (const id of mine.slice(2)) {
    const res = await fetch(`${url}/__test/sql`, { method: "POST", body: JSON.stringify({ sql: "INSERT INTO asset_face ", params: [id, person.id] }) });
    if (!res.ok) throw new Error(`a face: ${res.status} ${await res.text()}`);
  }
  const stack = await call("POST", "/stacks", a.token, { assetIds: mine.slice(0, 2) });
  const [album, gone] = [await call("POST", "/albums", b.token, { albumName: "t", assetIds: theirs, albumUsers: [{ userId: a.id, role: "editor" }] }), await call("POST", "/albums", a.token, { albumName: "g", assetIds: [mine[2]], albumUsers: [{ userId: b.id, role: "viewer" }] })];
  await call("POST", "/partners", a.token, { sharedWithId: b.id });

  const seen = new Set();
  const problems = [];
  const sync = async (types) => {
    const lines = await call("POST", "/sync/stream", a.token, { types });
    for (const l of lines) {
      seen.add(l.type);
      if (!enumOf("SyncEntityType").includes(l.type)) problems.push(`${l.type}: not a type of the pinned app`);
      const schema = components.schemas[SHAPE[l.type] ?? `Sync${l.type.replace(/^Sync/, "")}`] ?? (/^Sync/.test(l.type) ? { type: "object" } : null);
      problems.push(...(schema ? validate(components.schemas, schema, l.data) : ["no schema"]).map((x) => `${l.type} ${x}`));
    }
    await call("POST", "/sync/ack", a.token, { acks: lines.map((l) => l.ack) });
  };
  const all = enumOf("SyncRequestType");
  await sync(all);
  await call("POST", "/partners", b.token, { sharedWithId: a.id });
  await sync(all); // starts again
  await sync(all);
  await call("DELETE", `/partners/${b.id}`, a.token);
  await call("DELETE", `/albums/${gone.id}/user/${b.id}`, a.token);
  await sync(all);
  await call("DELETE", `/stacks/${stack.id}`, a.token);
  await call("DELETE", `/albums/${gone.id}`, a.token);
  await call("DELETE", `/albums/${album.id}/assets`, b.token, { ids: theirs.slice(0, 1) });
  await call("DELETE", "/assets", a.token, { ids: mine.slice(3), force: true });
  await call("DELETE", "/assets", b.token, { ids: theirs.slice(1, 2), force: true });
  await sync(all);
  await call("DELETE", `/partners/${a.id}`, b.token);
  await sync(all);
  await sync(all);

  // What the gateway can send, by its own list, was all sent, or this has shown nothing about it.
  const can = [...fs.readFileSync(path.join(import.meta.dirname, "../../../apps/immich-gateway-worker/src/immich/sync.ts"), "utf8").matchAll(/"((?:Asset|Partner|Album|Stack|Memory|User|AuthUser)[A-Za-z]*V\d)"/g)].map((m) => m[1]).filter((t) => enumOf("SyncEntityType").includes(t));
  const missed = [...new Set(can)].filter((t) => !seen.has(t) && !NEVER.has(t));
  for (const p of new Set(problems)) console.log(`FAIL: ${p}`);
  console.log(`sync: ${seen.size} types of line seen, ${new Set(problems).size} problems${missed.length ? `; not seen: ${missed.join(", ")}` : ""}`);
  code = problems.length || missed.length ? 1 : 0;
} finally {
  stop();
}
process.exit(code);
