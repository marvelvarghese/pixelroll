import type { RemovedConnection, StorageConnection, StorageConnectionDetail } from "@saas/contracts/photos";
import type { DrainProgress } from "@saas/contracts/placement";
import { controlScope, indexScope, repairCountsOn, type TenantContext } from "@saas/photos-db";
import type { StorageAdapter } from "@saas/storage-adapters";
import { audit } from "./alerts.js";
import { CHECK_KEY, domainOf, domainOfRow, fail, healthOf, ROLES, tenant, sharing, toWire, usageOf, type Actor, type ConnectionRow, type Domain } from "./connections.js";
import { adapterForRow, CustodyError, mintCredential, revokeCredential, storeCredential } from "./custody.js";
import type { Env } from "./env.js";
import { breakerChanged, saveHealth } from "./health.js";
import { indexer } from "./file-indexer.js";
import { chooseFolder, folderMoved, HOME_AGENT, toldApart } from "./home-agent.js";
import { errorResponse, successResponse } from "./http.js";
import { wakeKeeper } from "./keeper.js";
import { manifest, type StorageManifest } from "./manifests.js";
import { governorOf } from "./objects.js";
import type { ConnectionUsage } from "./ledger.js";
import { ledgerFor } from "./pool-ledger.js";
import { highWater } from "./space.js";
import { emptyTrash, MAX_TRASH_DAYS, trashOn } from "./trash.js";
import { probeConnection } from "./probe.js";
import { DEFAULT_POOL } from "./placement.js";

// What an owner or admin does to a connection that exists (PXH-10): change its
// settings, pause it, give it a new credential, drain it, remove it.
//
//   GET|PATCH|DELETE …/storage/connections/{con}
//   POST             …/storage/connections/{con}:reauth
//   POST             …/storage/connections/{con}/drain
//   POST             …/storage/connections/{con}/trash:empty

const CON = "(con_[0-9A-HJKMNP-TV-Z]{26})";
export const CONNECTION_RE = new RegExp(`^/v1/organizations/([^/]+)/storage/connections/${CON}$`);
export const REAUTH_RE = new RegExp(`^/v1/organizations/([^/]+)/storage/connections/${CON}:reauth$`);
export const DRAIN_RE = new RegExp(`^/v1/organizations/([^/]+)/storage/connections/${CON}/drain$`);
export const TRASH_EMPTY_RE = new RegExp(`^/v1/organizations/([^/]+)/storage/connections/${CON}/trash:empty$`);

const MODES = ["rw", "ro", "append", "import"] as const;
const TIERS = ["hot", "warm", "cold"] as const;
/** From a file's bytes being counted to its photo's row being there, with room to spare. */
const LANDING_MS = 60_000;

async function find(env: Env, org: string, connectionId: string, actor: Actor, requestId: string): Promise<{ ctx: TenantContext; row: ConnectionRow } | Response> {
  const ctx = await tenant(env, org, actor.id, requestId);
  if (ctx instanceof Response) return ctx;
  const row = await controlScope(env, ctx).first<ConnectionRow>("storage_connection", { id: connectionId, state: { not: "removed" } });
  return row ? { ctx, row } : errorResponse("not_found", "No such connection", 404, requestId);
}

/** Copies of photos there, and shards of them: what the photos would lose with it. */
async function copiesOn(env: Env, ctx: TenantContext, connectionId: string): Promise<number> {
  const s = indexScope(env, ctx);
  const [copies, shards] = await Promise.all([s.count("photos_replica", { connection_id: connectionId, state: { in: ["ok", "suspect", "pending", "draining"] } }), s.count("photos_shard", { connection_id: connectionId, state: { in: ["ok", "suspect", "draining"] } })]);
  return copies + shards;
}

async function wire(env: Env, ctx: TenantContext, connectionId: string): Promise<StorageConnection> {
  const row = (await controlScope(env, ctx).first<ConnectionRow>("storage_connection", { id: connectionId }))!;
  return toWire(row, await healthOf(env, ctx, connectionId), (await usageOf(env, ctx)).get(connectionId) ?? null);
}

async function detail(env: Env, ctx: TenantContext, connectionId: string): Promise<StorageConnectionDetail> {
  const [con, copies, trash, d] = await Promise.all([
    wire(env, ctx, connectionId),
    copiesOn(env, ctx, connectionId),
    trashOn(env, ctx, connectionId),
    controlScope(env, ctx).first<{ copies: number; started_at: number; finished_at: number | null }>("storage_drain", { connection_id: connectionId }),
  ]);
  const iso = (at: number) => new Date(at).toISOString();
  const drain: DrainProgress | null = d && con.state === "draining" ? { startedAt: iso(d.started_at), finishedAt: d.finished_at === null ? null : iso(d.finished_at), copies: d.copies, left: copies, waiting: copies ? await repairCountsOn(env, ctx, connectionId) : {} } : null;
  return { ...con, copies, drain, trash };
}

/** Is there another primary that new photos can still go to? */
async function anotherPrimary(env: Env, ctx: TenantContext, connectionId: string): Promise<boolean> {
  return (await controlScope(env, ctx).count("storage_connection", { id: { not: connectionId }, role: "primary", state: { in: ["active", "paused"] } })) > 0;
}

type Patch = Record<string, string | number | null>;

/** What a PATCH body asks for as columns, or what is wrong with it, by field. */
export function settings(b: Record<string, unknown>, row: Pick<ConnectionRow, "failure_domain">): { patch: Patch } | { fields: Record<string, string[]> } {
  const patch: Patch = {};
  const fields: Record<string, string[]> = {};
  const oneOf = (key: string, column: string, allowed: readonly string[]) => {
    if (b[key] === undefined) return;
    if (allowed.includes(b[key] as string)) patch[column] = b[key] as string;
    else fields[key] = [`One of ${allowed.join(", ")}`];
  };
  if (b.label !== undefined) {
    if (typeof b.label === "string" && b.label.trim()) patch.label = b.label.trim().slice(0, 80);
    else fields.label = ["Required"];
  }
  oneOf("role", "role", ROLES);
  oneOf("mode", "mode", MODES);
  oneOf("tier", "tier", TIERS);
  oneOf("state", "state", ["active", "paused"]);
  if (b.capBytes !== undefined) {
    if (b.capBytes === null || (Number.isSafeInteger(b.capBytes) && (b.capBytes as number) > 0)) patch.cap_bytes = b.capBytes as number | null;
    else fields.capBytes = ["A number of bytes above 0, or null for no limit"];
  }
  if (b.priority !== undefined) {
    if (Number.isInteger(b.priority) && (b.priority as number) >= 1 && (b.priority as number) <= 9) patch.priority = b.priority as number;
    else fields.priority = ["1 to 9"];
  }
  if (b.failureDomain !== undefined) {
    // The account is what the credential says it is; it is not set by hand.
    const d = (b.failureDomain ?? {}) as Record<string, unknown>;
    const next: Domain = domainOfRow(row);
    const text = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0 && v.trim().length <= 100;
    if (d.provider !== undefined) {
      if (text(d.provider)) next.provider = d.provider.trim();
      else fields["failureDomain.provider"] = ["1 to 100 characters"];
    }
    if (d.location === null) delete next.location;
    else if (d.location !== undefined) {
      if (text(d.location)) next.location = d.location.trim();
      else fields["failureDomain.location"] = ["1 to 100 characters, or null"];
    }
    patch.failure_domain = JSON.stringify(next);
  }
  return Object.keys(fields).length ? { fields } : { patch };
}

export async function handleConnection(request: Request, env: Env, org: string, connectionId: string, actor: Actor, requestId: string): Promise<Response> {
  const found = await find(env, org, connectionId, actor, requestId);
  if (found instanceof Response) return found;
  const { ctx, row } = found;
  if (request.method === "GET") return successResponse(await detail(env, ctx, connectionId), requestId);
  if (request.method === "PATCH") return change(request, env, ctx, row, actor, requestId);
  if (request.method === "DELETE") return remove(env, ctx, org, row, actor, requestId);
  return errorResponse("unsupported", "Method not allowed", 405, requestId);
}

async function change(request: Request, env: Env, ctx: TenantContext, row: ConnectionRow, actor: Actor, requestId: string): Promise<Response> {
  const b = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const made = settings(b, row);
  const days = b.trashDays;
  const badDays = days !== undefined && !(Number.isInteger(days) && (days as number) >= 0 && (days as number) <= MAX_TRASH_DAYS);
  if ("fields" in made || badDays) return errorResponse("validation_failed", "Invalid settings", 400, requestId, { fields: { ...("fields" in made ? made.fields : {}), ...(badDays ? { trashDays: [`0 to ${MAX_TRASH_DAYS}`] } : {}) } });
  const { patch } = made;
  if (row.role === "primary" && patch.role !== undefined && patch.role !== "primary" && !(await anotherPrimary(env, ctx, row.id))) {
    return errorResponse("policy_invalid", "A library keeps at least one primary", 409, requestId);
  }
  if (patch.state === "paused" && row.state === "draining") return errorResponse("policy_invalid", "This connection is being drained; stop that first", 409, requestId);
  // Taken back into use before it was empty.
  if (row.state === "draining" && patch.state === "active") await controlScope(env, ctx).delete("storage_drain", { connection_id: row.id });
  const changed = [...Object.keys(patch), ...(days === undefined ? [] : ["trash_days"])];
  if (changed.length) {
    await controlScope(env, ctx).update("storage_connection", { id: row.id }, { ...patch, updated_at: Date.now() });
    if (days !== undefined) await controlScope(env, ctx).upsertStatement("storage_connection_setting", ["connection_id"], { connection_id: row.id, trash_days: days as number, updated_at: Date.now() }).run();
    if (patch.cap_bytes !== undefined && env.POOL_LEDGER) {
      const u = await ledgerFor(env.POOL_LEDGER, ctx.tenantId, DEFAULT_POOL).call<ConnectionUsage>({ op: "set", connectionId: row.id, capBytes: patch.cap_bytes as number | null });
      if (u.crossed) await highWater(env, ctx, u);
    }
    await audit(env, ctx, "storage.connection.updated", row, `Storage connection "${row.label}" changed`, { actor, requestId, payload: { changed } });
  }
  // What it is for, or whether it takes files, decides where every photo's copies belong.
  if (["role", "state", "mode", "cap_bytes", "failure_domain"].some((k) => k in patch)) await wakeKeeper(env, ctx.tenantId, { survey: "connection_changed" });
  else if (days !== undefined) await wakeKeeper(env, ctx.tenantId);
  // Nobody checked it while it was paused. What is found shows in its health;
  // it is resumed either way.
  if (row.state === "paused" && patch.state === "active") {
    await probeConnection(env, ctx, { ...row, ...(patch as Partial<ConnectionRow>) }, requestId).catch(() => undefined);
    await indexer(env, ctx, row.id, { op: "scan", full: false });
  }
  return successResponse(await wire(env, ctx, row.id), requestId);
}

async function remove(env: Env, ctx: TenantContext, org: string, row: ConnectionRow, actor: Actor, requestId: string): Promise<Response> {
  const held = await copiesOn(env, ctx, row.id);
  if (held > 0) return errorResponse("not_drained", `This connection still holds ${held} copies; drain it first`, 409, requestId, { copies: held });
  const scope = controlScope(env, ctx);
  if (row.role === "primary" && !(await anotherPrimary(env, ctx, row.id)) && (await scope.count("storage_connection", { id: { not: row.id }, state: { not: "removed" } })) > 0) {
    return errorResponse("policy_invalid", "Make another connection primary first", 409, requestId);
  }
  // An upload that began before this can still land here, and its photo's row is
  // written a moment after its bytes: so new ones are stopped first, and then
  // the last to land is waited for.
  if (row.state === "active") await scope.update("storage_connection", { id: row.id, state: "active" }, { state: "draining", updated_at: Date.now() });
  const back = async (response: Response): Promise<Response> => {
    if (row.state === "active") await scope.update("storage_connection", { id: row.id, state: "draining" }, { state: "active", updated_at: Date.now() });
    return response;
  };
  const u = env.POOL_LEDGER ? await ledgerFor(env.POOL_LEDGER, ctx.tenantId, DEFAULT_POOL).call<ConnectionUsage>({ op: "usage", connectionId: row.id }).catch(() => null) : null;
  if (u && (u.reservedBytes > 0 || (u.wroteAt ?? 0) > Date.now() - LANDING_MS)) return back(errorResponse("not_drained", "Files were still being written to this connection a moment ago; try again in a minute", 409, requestId, { copies: 0 }));
  const late = await copiesOn(env, ctx, row.id);
  if (late > 0) return back(errorResponse("not_drained", `This connection still holds ${late} copies; drain it first`, 409, requestId, { copies: late }));
  await scope.update("storage_connection", { id: row.id }, { state: "removed", updated_at: Date.now() });
  // What is left are copies known to be gone, and those that could not be deleted because it did not answer.
  await indexScope(env, ctx).delete("photos_replica", { connection_id: row.id });
  await indexScope(env, ctx).delete("photos_shard", { connection_id: row.id });
  // And what is in its trash folder, which is its owner's now: said, because the photos were deleted and their files were not.
  const { files, bytes } = await trashOn(env, ctx, row.id);
  await indexScope(env, ctx).delete("photos_trash_file", { connection_id: row.id });
  await scope.delete("storage_pool_member", { connection_id: row.id });
  // A home agent has other uses; it is revoked on its own page.
  if (row.provider !== HOME_AGENT) await revokeCredential(env.INTEGRATIONS_WORKER, org, row.integration_ref, requestId).catch(() => undefined);
  await indexer(env, ctx, row.id, { op: "stop" });
  // Nobody is to be written to about a connection that is gone.
  await saveHealth(env, ctx, row.id, { alert_email: null });
  await audit(env, ctx, "storage.connection.removed", row, `Storage connection "${row.label}" removed${files ? `; ${files} ${files === 1 ? "file" : "files"} of deleted photos ${files === 1 ? "is" : "are"} still in that storage` : ""}`, { actor, requestId, payload: { filesLeft: files } });
  return successResponse({ id: row.id, state: "removed", filesLeft: { files, bytes } } satisfies RemovedConnection, requestId);
}

/**
 * Starts emptying a connection (PXP-8): nothing new is placed on it, and the
 * keeper gives each photo on it a copy elsewhere, checks that copy at its
 * provider, and only then deletes the one here. It can be removed once it holds
 * none. Setting it to active again stops that.
 */
export async function handleDrain(env: Env, org: string, connectionId: string, actor: Actor, requestId: string): Promise<Response> {
  const found = await find(env, org, connectionId, actor, requestId);
  if (found instanceof Response) return found;
  const { ctx, row } = found;
  if (row.role === "primary" && !(await anotherPrimary(env, ctx, connectionId))) return errorResponse("policy_invalid", "Make another connection primary first", 409, requestId);
  if (row.state !== "draining") {
    const scope = controlScope(env, ctx);
    const now = Date.now();
    await scope.atomically([
      scope.updateStatement("storage_connection", { id: connectionId }, { state: "draining", updated_at: now }),
      scope.upsertStatement("storage_drain", ["connection_id"], { connection_id: connectionId, copies: await copiesOn(env, ctx, connectionId), started_at: now, finished_at: null }),
    ]);
    await audit(env, ctx, "storage.connection.updated", row, `Storage connection "${row.label}" is being drained`, { actor, requestId, payload: { changed: ["state"], state: "draining" } });
  }
  await wakeKeeper(env, ctx.tenantId, { survey: "draining" });
  return successResponse(await detail(env, ctx, connectionId), requestId, 202);
}

/** Deletes what is in a connection's trash folder without waiting for its days to pass. */
export async function handleTrashEmpty(env: Env, org: string, connectionId: string, actor: Actor, requestId: string): Promise<Response> {
  const found = await find(env, org, connectionId, actor, requestId);
  if (found instanceof Response) return found;
  const { ctx, row } = found;
  const files = await emptyTrash(env, ctx, connectionId);
  if (files) {
    await audit(env, ctx, "storage.connection.updated", row, `Trash on storage connection "${row.label}" emptied`, { actor, requestId, payload: { changed: ["trash"], files } });
    await wakeKeeper(env, ctx.tenantId);
  }
  return successResponse(await detail(env, ctx, connectionId), requestId, 202);
}

/** The new credential, in custody, with what it says about itself. */
async function newCredential(env: Env, org: string, row: ConnectionRow, m: StorageManifest, b: Record<string, unknown>, actor: Actor, requestId: string): Promise<{ ref: string }> {
  if (m.connect === "oauth") return { ref: b.integrationRef as string };
  // What is not secret need not be typed again: it is taken from the old credential.
  const old = await mintCredential(env.INTEGRATIONS_WORKER, org, row.integration_ref, requestId).catch(() => null);
  const kept = Object.fromEntries(m.fields.filter((f) => !f.secret && old?.facts && f.key in old.facts).map((f) => [f.key, (old!.facts as Record<string, unknown>)[f.key]]));
  const typed = Object.fromEntries(Object.entries((b.credentials ?? {}) as Record<string, unknown>).filter(([, v]) => v !== ""));
  return storeCredential(env.INTEGRATIONS_WORKER, m.id, org, actor.id, { ...kept, ...typed }, requestId);
}

/**
 * Gives a connection a new credential. It has to reach the same storage: the
 * copies the connection holds, or, when it holds none, the same account.
 * Otherwise every copy on it would be lost to us, and it is a new connection
 * that is wanted. The old credential stays in use until the new one has passed.
 */
export async function handleReauth(request: Request, env: Env, org: string, connectionId: string, actor: Actor, requestId: string): Promise<Response> {
  const found = await find(env, org, connectionId, actor, requestId);
  if (found instanceof Response) return found;
  const { ctx, row } = found;
  const m = manifest(row.provider);
  if (!m) return errorResponse("validation_failed", "This provider is no longer offered", 400, requestId);
  const b = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const scope = controlScope(env, ctx);
  if (m.connect === "oauth") {
    if (typeof b.integrationRef !== "string") return errorResponse("validation_failed", `integrationRef from the ${m.displayName} sign-in is required`, 400, requestId);
    // As when adding: a credential in use must not be revoked below.
    if ((await scope.count("storage_connection", { integration_ref: b.integrationRef, state: { not: "removed" } })) > 0) return errorResponse("credential_in_use", "That sign-in is already a connection", 409, requestId);
  }

  const was = domainOfRow(row);
  let ref: string | undefined;
  try {
    let is: Domain;
    let adapter: StorageAdapter;
    let place: Record<string, string> = {};
    if (m.connect === "agent") {
      // The same folder through another agent, or the disk in another machine.
      const [, ...root] = row.root_path.split("/");
      const home = await chooseFolder(env, ctx, b, root.join("/"), row.id);
      ref = home.ref;
      is = home.domain;
      adapter = home.adapter;
      place = { root_path: home.rootPath };
      // Before its photos are looked for: another connection's copies of the same photos have the same names.
      if (!home.readOnly && (row.mode === "rw" || row.mode === "append")) {
        const mark = `${CHECK_KEY}-${crypto.randomUUID()}`;
        const file = await adapter.put(mark, new TextEncoder().encode(`pixelroll ${new Date().toISOString()}`), "text/plain");
        const { same, silent } = await sharing(env, ctx, m.id, mark, requestId, { not: row.id, told: toldApart(is) });
        await adapter.delete(file.path);
        if (same) throw new CustodyError(409, "same_place", `That is the folder "${same}" already uses. Two connections to one folder keep one copy, not two`);
        if (silent && b.separate !== true) throw new CustodyError(409, "place_unknown", `"${silent}" does not answer, so PixelRoll cannot tell whether this is the same storage. Try again when it does, or confirm that this is another place`);
      }
    } else {
      ref = (await newCredential(env, org, row, m, b, actor, requestId)).ref;
      const minted = await mintCredential(env.INTEGRATIONS_WORKER, org, ref, requestId);
      if (minted.provider !== m.id) throw new CustodyError(400, "validation_failed", `Not a ${m.displayName} credential`);
      is = domainOf(m.id, minted.facts ?? {}, ref);
      adapter = adapterForRow(minted, row);
    }
    // Another level of access can see the account from another folder.
    if ((is.access ?? "app") !== (was.access ?? "app")) throw new CustodyError(409, "different_access", "Sign in with the same access as before, or add it as a new connection");

    const held = await indexScope(env, ctx).select<{ path: string }>("photos_replica", { connection_id: connectionId, state: { in: ["ok", "suspect"] } }, { columns: ["path"], orderBy: [["created_at", "desc"]], limit: 5 });
    if (held.length === 0) held.push(...(await indexScope(env, ctx).select<{ path: string }>("photos_shard", { connection_id: connectionId, state: { in: ["ok", "suspect"] } }, { columns: ["path"], orderBy: [["created_at", "desc"]], limit: 5 })));
    if (held.length) {
      let reached = false;
      for (const { path } of held) if ((reached = (await adapter.head(path)) !== null)) break;
      if (!reached) throw new CustodyError(409, "different_account", "That works, but it does not have the photos this connection holds. Use the same account, or add it as a new connection");
    } else if (m.connect !== "agent" && known(is.account) && known(was.account) && is.account.toLowerCase() !== was.account.toLowerCase()) {
      throw new CustodyError(409, "different_account", `This connection is ${was.account}. Use the same account, or add it as a new connection`);
    }
    if (row.mode === "rw" || row.mode === "append") {
      const probe = await adapter.put(CHECK_KEY, new TextEncoder().encode(`pixelroll ${new Date().toISOString()}`), "text/plain");
      await adapter.delete(probe.path);
    } else await adapter.list({ limit: 1 });

    // Only if nobody else reconnected or removed it meanwhile.
    const domain: Domain = m.connect === "agent" ? { ...was, ...is } : { ...was, ...(known(is.account) ? { account: is.account } : {}) };
    const swapped = await scope.update("storage_connection", { id: connectionId, integration_ref: row.integration_ref, state: { not: "removed" } }, { integration_ref: ref, ...place, failure_domain: JSON.stringify(domain), updated_at: Date.now() });
    if (swapped === 0) throw new CustodyError(409, "conflict", "This connection was changed at the same time; look at it again");
    if (m.connect === "agent") await folderMoved(env, ctx, connectionId, domain);
  } catch (err) {
    if (ref && m.connect !== "agent") await revokeCredential(env.INTEGRATIONS_WORKER, org, ref, requestId).catch(() => undefined);
    return fail(err, requestId);
  }

  if (m.connect !== "agent") await revokeCredential(env.INTEGRATIONS_WORKER, org, row.integration_ref, requestId).catch(() => undefined);
  // Whoever gave the credential is the one who can give the next.
  await saveHealth(env, ctx, connectionId, { alert_email: actor.email });
  await audit(env, ctx, "storage.connection.reconnected", row, `Storage connection "${row.label}" reconnected`, { actor, requestId });
  await governorOf(env, ctx, row)?.reset().catch(() => undefined);
  await breakerChanged(env, ctx, connectionId, "closed", null);
  await probeConnection(env, ctx, (await scope.first<ConnectionRow>("storage_connection", { id: connectionId }))!, requestId).catch(() => undefined);
  await indexer(env, ctx, connectionId, { op: "scan", full: false });
  return successResponse(await wire(env, ctx, connectionId), requestId);
}

/** An account the provider named; without one the domain holds the credential's ref. */
const known = (account: string | undefined): account is string => account !== undefined && !account.startsWith("isc_");
