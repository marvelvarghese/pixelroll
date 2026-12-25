import type { PhotoProof } from "@saas/contracts/photos";
import { contextForTenant, indexScope, type TenantContext } from "@saas/photos-db";
import type { StorageAdapter } from "@saas/storage-adapters";
import { checkCopy } from "./check.js";
import type { Env } from "./env.js";
import { ASSET_COLUMNS, type AssetRow } from "./facts.js";
import { errorResponse, successResponse } from "./http.js";
import { connectionAdapter, priorityOf } from "./objects.js";
import { layoutOf, type Layout } from "./placement.js";
import { shardsStand } from "./shards.js";
import { look, type CopyRow, type Look } from "./survey.js";

// Whether photos are stored as their rules ask, found out now (PXN-13). Somebody
// is about to delete the file they were made from. What the index says is how it
// was at the last look: the rules may have changed since, and a copy may be gone.
// So the rules are read as they are, and every copy is asked for at its provider.
// Whatever cannot be found out is no proof. Nothing is written down about a
// copy that is found bad: a question must not set repairs going.
//
//   POST /v1/internal/tenants/{ten}/assets:prove   {assetIds}

export const PROVE_RE = /^\/v1\/internal\/tenants\/(ten_[0-9A-HJKMNP-TV-Z]{26})\/assets:prove$/;
export const PROVE_MOST = 20;
/** A provider that has not answered by then has not proven anything. Below what api-edge waits. */
const PATIENCE_MS = 20_000;

/** As much of a copy as is read for this, when its provider has no checksum that is as it was. */
const READ_NOW = 32 * 1024 ** 2;
/** So many are read at the same time, for one question. Each goes through in pieces and is never held whole; twenty photos on two storages are still over a gigabyte. */
const READS = 3;
type Turn = <T>(read: () => Promise<T>) => Promise<T>;
function turns(most: number): Turn {
  let free = most;
  const waiting: (() => void)[] = [];
  return async (read) => {
    if (free > 0) free--;
    else await new Promise<void>((go) => void waiting.push(go));
    try {
      return await read();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else free++;
    }
  };
}

export type Proof = Pick<PhotoProof, "proven" | "why" | "copies">;

/** Is this copy there now, and the photo? By a checksum of its provider's that has not changed since the copy was proven, or else by all of its bytes. */
async function ask(env: Env, ctx: TenantContext, a: StorageAdapter, c: CopyRow, turn: Turn): Promise<"ok" | "gone" | "unchecked"> {
  const now = await a.head(c.path);
  if (!now || now.sizeBytes !== c.size_bytes) return "gone";
  if (now.providerChecksum !== null && now.providerChecksum === c.provider_checksum) return "ok";
  if (c.size_bytes > READ_NOW) return "unchecked";
  const v = await turn(() => checkCopy(env, ctx, a, c, { read: true }));
  // Without a checksum of ours to hold it against, as of a photo that is deleted just now, it says ok and has read nothing.
  return v.state !== "ok" ? "gone" : v.read ? "ok" : "unchecked";
}

async function proofOf(env: Env, ctx: TenantContext, layout: Layout, l: Look, open: (id: string) => Promise<StorageAdapter>, turn: Turn): Promise<Proof> {
  const { e, copies } = l.original;
  const no = (why: NonNullable<PhotoProof["why"]>, good: number): Proof => ({ proven: false, why, copies: { good, wanted: e.wanted } });
  if (l.asset.trashed_at !== null) return no("trashed", 0);
  if (e.state !== "ok" || e.missing.length > 0 || e.held < Math.max(1, e.wanted)) return no("copies_missing", e.held);
  const at = new Map(layout.conns.map((c) => [c.id, c]));
  const extra = new Set(e.extra.map((x) => x.copyId));
  // One that is only waiting to be taken away proves nothing, and need not answer.
  const counted = copies.filter((c) => c.state === "ok" && !extra.has(c.id) && at.has(c.connection_id) && at.get(c.connection_id)!.state !== "draining");
  const said = await Promise.all(counted.map((c) => open(c.connection_id).then((a) => ask(env, ctx, a, c, turn)).catch(() => "silent" as const)));
  const whole = said.filter((x) => x === "ok").length;
  let cut = 0;
  if (l.shards?.wanted && !l.shards.unfit) {
    const stand = await shardsStand(env, ctx, layout, l.asset.id, copies.find((c) => c.sha256)?.sha256 ?? l.shards.cut?.sha256 ?? null, { read: false, note: false }, open);
    if (!stand.complete) return no(stand.silent ? "unreachable" : "copies_missing", whole);
    cut = 1;
  }
  if (said.includes("gone")) return no("copies_missing", whole);
  if (said.includes("silent")) return no("unreachable", whole);
  if (said.includes("unchecked")) return no("unchecked", whole);
  if (whole + cut < Math.max(1, e.wanted)) return no("copies_missing", whole + cut);
  return { proven: true, copies: { good: whole + cut, wanted: e.wanted } };
}

export async function handleProve(request: Request, env: Env, tenantId: string, requestId: string): Promise<Response> {
  const ctx = await contextForTenant(env, tenantId, "internal:photos-worker");
  if (!ctx) return errorResponse("tenant_not_found", "No such tenant", 404, requestId);
  const ids = ((await request.json().catch(() => null)) as { assetIds?: unknown } | null)?.assetIds;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > PROVE_MOST || !ids.every((i) => typeof i === "string")) return errorResponse("validation_failed", `assetIds: 1 to ${PROVE_MOST}`, 400, requestId);
  const layout = await layoutOf(env, ctx);
  const looks = await look(env, ctx, layout, await indexScope(env, ctx).select<AssetRow>("photos_asset", { id: { in: ids as string[] } }, { columns: ASSET_COLUMNS }));
  const opened = new Map<string, Promise<StorageAdapter>>();
  const open = (id: string): Promise<StorageAdapter> => {
    if (!opened.has(id)) opened.set(id, connectionAdapter(env, ctx, id, requestId, { priority: priorityOf(request) }).then((c) => c.adapter));
    return opened.get(id)!;
  };
  const turn = turns(READS);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((done) => void (timer = setTimeout(() => done(null), PATIENCE_MS)));
  const out: Record<string, Proof> = {};
  await Promise.all(
    looks.map(async (l) => {
      const p = await Promise.race([proofOf(env, ctx, layout, l, open, turn).catch(() => null), late]);
      out[l.asset.id] = p ?? { proven: false, why: "unreachable", copies: { good: 0, wanted: l.original.e.wanted } };
    }),
  );
  clearTimeout(timer);
  return successResponse(out, requestId);
}
