import { createHash } from "node:crypto";
import type { StorageConnectionDetail } from "@saas/contracts/photos";
import { data, errorCode, pass } from "../hub-world";
import { placementWorld } from "../placement-world";

// PXP4's "done when", at its full size: a connection with 10,000 copies is
// drained, each copy is rebuilt elsewhere, and only then can it be removed. Too
// long for every pull request; run it with `pnpm run drain` (COPIES=… for fewer).

const COPIES = Number(process.env.COPIES ?? 10_000);

it(`drains ${COPIES} copies`, async () => {
  const w = await placementWorld();
  const a = await w.bucket("a", "primary");
  const db = w.env.DB_IDX_00 as D1Database;
  for (let i = 0; i < COPIES; i++) {
    const n = String(i).padStart(26, "0");
    const body = new TextEncoder().encode(`photo ${i}`);
    const md5 = createHash("md5").update(body).digest("hex");
    w.buckets.get("a.test")!.objects.set(`pix/${i}`, { body, etag: md5, meta: {}, at: 0 });
    await db.batch([
      db.prepare("INSERT INTO photos_asset (id, tenant_id, library_id, owner_id, checksum_sha1, kind, mime, size_bytes, taken_at, replica_state, created_at, updated_at) VALUES (?, ?, ?, 'usr_owner', ?, 'image', 'image/jpeg', ?, 1, 'ok', 1, 1)").bind(`ast_${n}`, w.tenantId, w.libraryId, n.padStart(40, "0"), body.length),
      db.prepare("INSERT INTO photos_replica (id, tenant_id, asset_id, connection_id, path, provider_checksum, checksum_kind, sha256, size_bytes, state, created_at) VALUES (?, ?, ?, ?, ?, ?, 'etag', ?, ?, 'ok', 1)").bind(`rep_${n}`, w.tenantId, `ast_${n}`, a.id, `pix/${i}`, md5, createHash("sha256").update(body).digest("hex"), body.length),
    ]);
  }
  await w.bucket("b", "primary");
  await w.bucket("c", "primary");
  await w.call(`/storage/connections/${a.id}/drain`, "POST");
  const started = performance.now();
  let alarms = 0;
  let refused = 0;
  for (;;) {
    const rang = (await w.keepers.ring()) + (await w.transfers.ring());
    alarms += rang;
    if (rang === 0) break;
    // Whatever moment it is asked at, while there is one copy left it is refused.
    if (alarms % 50 === 0) {
      const left = (await w.rows<{ n: number }>("SELECT count(*) AS n FROM photos_replica WHERE connection_id = ? AND state IN ('ok', 'suspect', 'pending')", a.id))[0]!.n;
      if (left > 0) {
        expect(await errorCode(await w.call(`/storage/connections/${a.id}`, "DELETE"))).toEqual([409, "not_drained"]);
        refused++;
      }
    }
  }
  console.warn(`${COPIES} copies in ${Math.round((performance.now() - started) / 1000)} s and ${alarms} alarms; removal refused ${refused} times on the way`);
  expect((await data<StorageConnectionDetail>(await w.call(`/storage/connections/${a.id}`))).drain).toMatchObject({ copies: COPIES, left: 0, finishedAt: expect.any(String) });
  expect(w.on("a")).toEqual([]);
  expect(w.on("b").length + w.on("c").length).toBe(COPIES);
  const good = [...(await w.vouched()).values()];
  expect(good).toHaveLength(COPIES);
  expect(good.every((n) => n === 1)).toBe(true);
  pass(61_000);
  expect((await w.call(`/storage/connections/${a.id}`, "DELETE")).status).toBe(200);
});
