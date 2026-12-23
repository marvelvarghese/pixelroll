import { toImmichId } from "@saas/contracts/immich-ids";
import type { AppUser } from "./auth.js";
import { userUuid } from "./auth.js";
import { syncAsset, syncExif, type FeedAsset } from "./assets.js";
import { sessionOf, signedIn } from "./groups.js";
import { immichError } from "./http.js";
import { nativeFetch, nativeJson, serverLibraries } from "./native.js";
import { peopleLines } from "./people.js";
import { on, type ServerRequest } from "./surface.js";

// PX-20: the sync stream (USED-ENDPOINTS.md, risk PX-G). The v4 app builds its
// timeline from `POST /sync/stream`: JSON lines `{type, data, ack}` per
// requested stream, then `SyncCompleteV1`. It acks the last line of each batch
// (`POST /sync/ack`); the gateway stores those as native device cursors (one
// device per app session), so the next stream starts after them.
//
// Streams served now: AuthUsersV2/V1, UsersV1, AssetsV2 (with AssetDeleteV1),
// AssetExifsV1, and PeopleV1 and AssetFacesV3 (PXI-10), which have a feed of
// their own. The rest (albums, partners, memories, stacks …) are
// answered with nothing until the immich-server epic (PXK) builds them.

const SERVED = new Set(["AuthUsersV1", "AuthUsersV2", "UsersV1", "AssetsV2", "AssetExifsV1", "PeopleV1", "AssetFacesV3"]);
/** Which stream an ack's entity type belongs to. */
const STREAM_OF: Record<string, string> = {
  AuthUserV1: "AuthUsersV1", AuthUserV2: "AuthUsersV2", UserV1: "UsersV1",
  AssetV2: "AssetsV2", AssetDeleteV1: "AssetsV2", AssetExifV1: "AssetExifsV1",
  PersonV1: "PeopleV1", PersonDeleteV1: "PeopleV1", AssetFaceV3: "AssetFacesV3", AssetFaceDeleteV1: "AssetFacesV3",
};
const ACK_RE = /^([A-Za-z0-9]+)\|(\d+)\|/;

const line = (type: string, data: unknown, seq: number) => `${JSON.stringify({ type, data, ack: `${type}|${seq}|` })}\n`;
const iso = (ms: number) => new Date(ms).toISOString();

async function cursors(r: ServerRequest, u: AppUser): Promise<Record<string, number>> {
  return nativeJson<Record<string, number>>(r, u, `/photos/cursors?device=${sessionOf(u)}`);
}

/** Every change after `after` in the server's libraries, merged in feed order. */
async function changesAfter(r: ServerRequest, u: AppUser, after: number) {
  const changes: { seq: number; entity: string; entityId: string; op: string }[] = [];
  const assets: Record<string, FeedAsset> = {};
  for (const lib of await serverLibraries(r, u)) {
    let from = after;
    for (let page = 0; page < 50; page++) {
      const p = await nativeJson<{ changes: typeof changes; assets: Record<string, FeedAsset>; cursor: number; more: boolean }>(r, u, `/photos/libraries/${lib}/changes?after=${from}&limit=1000`);
      changes.push(...p.changes);
      Object.assign(assets, p.assets);
      from = p.cursor;
      if (!p.more) break;
    }
  }
  changes.sort((a, b) => a.seq - b.seq);
  return { changes, assets };
}

on(
  "POST",
  "/sync/stream",
  signedIn(async (r, u) => {
    const b = (await r.request.json().catch(() => null)) as { types?: unknown; reset?: unknown } | null;
    const types = Array.isArray(b?.types) ? (b!.types as unknown[]).filter((t): t is string => typeof t === "string") : [];
    if (types.length === 0) return immichError(400, "types is required");
    if (b?.reset === true) await nativeFetch(r, u, `/photos/cursors?device=${sessionOf(u)}`, { method: "DELETE" });
    const at = await cursors(r, u);
    let out = "";
    let top = 0;
    const user = { id: userUuid(u.userId), email: u.email, name: u.name ?? u.email.split("@")[0], deletedAt: null, hasProfileImage: false, profileChangedAt: iso(r.server.created_at), avatarColor: "primary" };

    for (const t of types.filter((x) => SERVED.has(x))) {
      const from = at[t] ?? 0;
      if (t === "AuthUsersV1" || t === "AuthUsersV2") {
        if (from === 0) {
          out += line(t === "AuthUsersV2" ? "AuthUserV2" : "AuthUserV1", {
            ...user, isAdmin: u.isAdmin, oauthId: "", pinCode: null, quotaSizeInBytes: null, quotaUsageInBytes: 0, storageLabel: null,
          }, 1);
        }
        continue;
      }
      if (t === "UsersV1") {
        if (from === 0) out += line("UserV1", user, 1);
        continue;
      }
      if (t === "PeopleV1" || t === "AssetFacesV3") {
        for (const [type, data, seq] of await peopleLines(r, u, t, from)) out += line(type, data, seq);
        continue;
      }
      const { changes, assets } = await changesAfter(r, u, from);
      const seen = new Set<string>();
      // Newest state once per asset, in feed order of its last change.
      const lastSeq = new Map<string, number>();
      for (const c of changes) if (c.entity === "asset") lastSeq.set(c.entityId, c.seq);
      for (const c of changes) {
        if (c.entity !== "asset" || lastSeq.get(c.entityId) !== c.seq || seen.has(c.entityId)) continue;
        seen.add(c.entityId);
        top = Math.max(top, c.seq);
        const a = assets[c.entityId];
        if (t === "AssetsV2") {
          out += c.op === "delete" || !a ? line("AssetDeleteV1", { assetId: toImmichId(c.entityId) }, c.seq) : line("AssetV2", syncAsset(a), c.seq);
        } else if (a && c.op !== "delete") {
          out += line("AssetExifV1", syncExif(a), c.seq);
        }
      }
    }
    out += line("SyncCompleteV1", {}, top);
    return new Response(out, { headers: { "content-type": "application/jsonlines+json" } });
  }),
);

on(
  "POST",
  "/sync/ack",
  signedIn(async (r, u) => {
    const b = (await r.request.json().catch(() => null)) as { acks?: unknown } | null;
    const acks = Array.isArray(b?.acks) ? (b!.acks as unknown[]).filter((a): a is string => typeof a === "string").slice(0, 100) : [];
    const next: Record<string, number> = {};
    for (const a of acks) {
      const m = ACK_RE.exec(a);
      const stream = m ? STREAM_OF[m[1]!] : undefined;
      if (stream) next[stream] = Math.max(next[stream] ?? 0, Number(m![2]));
    }
    if (Object.keys(next).length) {
      await nativeFetch(r, u, "/photos/cursors", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ device: sessionOf(u), cursors: next }) });
    }
    return new Response(null, { status: 204 });
  }),
);

on(
  "DELETE",
  "/sync/ack",
  signedIn(async (r, u) => {
    await nativeFetch(r, u, `/photos/cursors?device=${sessionOf(u)}`, { method: "DELETE" });
    return new Response(null, { status: 204 });
  }),
);
