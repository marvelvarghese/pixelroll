import { contextForTenant, controlScope, type TenantContext } from "@saas/photos-db";
import { HomeAgentAdapter, type StorageAdapter } from "@saas/storage-adapters";
import { agentLink } from "./agent-link.js";
import { agentOf } from "./agents.js";
import { domainOfRow, type ConnectionRow, type Domain } from "./connections.js";
import { CustodyError } from "./custody.js";
import type { Env } from "./env.js";
import { breakerChanged } from "./health.js";
import { governorOf } from "./objects.js";

// Connections whose storage is a folder at somebody's home (home-agent design
// §1, PXG-5). There is no credential in custody: `integration_ref` is the
// agent's id, and `root_path` begins with the folder's name there. The agent is
// looked up among the tenant's own each time, so a connection can never reach
// another tenant's machine, whatever its row says.

export const HOME_AGENT = "home-agent";
const FOLDER_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

export async function homeAdapter(env: Env, ctx: TenantContext, row: Pick<ConnectionRow, "id" | "integration_ref" | "root_path">): Promise<HomeAgentAdapter> {
  if (!env.AGENT_SESSION) throw new CustodyError(503, "internal_error", "Agents are not available");
  if (!(await agentOf(env, ctx, row.integration_ref))) throw new CustodyError(409, "connection_tripped", "This agent was revoked; choose another for this connection");
  const [folder, ...rest] = row.root_path.split("/");
  return new HomeAgentAdapter({ link: agentLink(env.AGENT_SESSION, row.integration_ref), folder: folder!, rootPath: rest.join("/"), label: row.id });
}

/** The machine is back: its connections are used again at once, and not when their breakers would next have tried. */
export async function agentIsBack(env: Env, tenantId: string, agentId: string): Promise<void> {
  const ctx = await contextForTenant(env, tenantId, "internal:agent-session");
  if (!ctx) return;
  const scope = controlScope(env, ctx);
  for (const row of await scope.select<ConnectionRow>("storage_connection", { provider: HOME_AGENT, integration_ref: agentId, breaker: { not: "closed" }, state: { not: "removed" } })) {
    const health = await scope.first<{ breaker_reason: string | null }>("storage_connection_health", { connection_id: row.id });
    if (health?.breaker_reason === "auth") continue;
    // It is the folder that has to be back: the machine can be on and its disk gone, and
    // then its copies have been away since the breaker first opened.
    const there = await homeAdapter(env, ctx, row).then((a) => a.quota()).then(() => true, () => false);
    if (!there) continue;
    await governorOf(env, ctx, row)?.reset();
    await breakerChanged(env, ctx, row.id, "closed", null);
  }
}

export interface HomeChoice {
  ref: string;
  rootPath: string;
  domain: Domain;
  readOnly: boolean;
  adapter: StorageAdapter;
}

/**
 * Whether what is known of two folders says that they are different places:
 * chooseFolder has compared all that have ids. One without is only told by asking it.
 */
export const toldApart = (to: Domain) => (o: ConnectionRow): boolean => o.provider === HOME_AGENT && !!to.folders?.length && !!domainOfRow(o).folders?.length;

/**
 * A connection moved to another agent. Others in the same folder are lost
 * together with it, wherever they are reached from, so they go by its provider.
 */
export async function folderMoved(env: Env, ctx: TenantContext, movedId: string, to: Domain): Promise<void> {
  const scope = controlScope(env, ctx);
  for (const o of await scope.select<ConnectionRow>("storage_connection", { provider: HOME_AGENT, id: { not: movedId }, state: { not: "removed" } })) {
    const was = domainOfRow(o);
    if (was.provider === to.provider || !was.folders?.some((x) => to.folders?.includes(x))) continue;
    // Where it is may have been written by a person.
    const next: Domain = { ...was, ...(to.provider ? { provider: to.provider } : {}), ...(was.location === was.provider && to.location ? { location: to.location } : {}) };
    await scope.update("storage_connection", { id: o.id, failure_domain: o.failure_domain }, { failure_domain: JSON.stringify(next), updated_at: Date.now() });
  }
}

/** By names as SMB, macOS and Windows compare them: there "PixelRoll" and "pixelroll" are one folder. */
const plain = (path: string) => path.normalize("NFC").toLowerCase();
const inside = (a: string, b: string) => plain(a) === plain(b) || plain(a).startsWith(`${plain(b)}/`);

/**
 * The folder a person chose: `agentId`, `folder` and, for a place in it,
 * `rootPath`. The agent has to be there and offer it now. `except` is the
 * connection that is being moved here.
 */
export async function chooseFolder(env: Env, ctx: TenantContext, b: Record<string, unknown>, fallbackRoot: string, except?: string): Promise<HomeChoice> {
  const agent = typeof b.agentId === "string" ? await agentOf(env, ctx, b.agentId) : null;
  if (!agent || !env.AGENT_SESSION) throw new CustodyError(400, "validation_failed", "agentId: one of this workspace's home agents");
  const status = await agentLink(env.AGENT_SESSION, agent.id).status();
  if (!status.online) throw new CustodyError(409, "agent_offline", `${agent.name} is not connected now. Start the agent there and try again`);
  const folder = typeof b.folder === "string" && FOLDER_RE.test(b.folder) ? status.hello!.folders.find((f) => f.name === b.folder) : undefined;
  if (!folder) throw new CustodyError(400, "validation_failed", `folder: one that ${agent.name} offers`);
  // One that is only read has the person's own files, and is seen whole: nothing of ours goes into it.
  const under = (typeof b.rootPath === "string" ? b.rootPath : folder.readOnly && !except ? "" : fallbackRoot).replace(/^\/+|\/+$/g, "").slice(0, 200);
  const rootPath = under ? `${folder.name}/${under}` : folder.name;
  const others = await controlScope(env, ctx).select<ConnectionRow>("storage_connection", { provider: HOME_AGENT, state: { not: "removed" } });
  // One file must not be two connections' copy: it would count as two and be lost as one.
  if (others.some((o) => o.id !== except && o.integration_ref === agent.id && (inside(o.root_path, rootPath) || inside(rootPath, o.root_path)))) throw new CustodyError(409, "same_place", "Another connection uses this folder already");
  const adapter = await homeAdapter(env, ctx, { id: folder.name, integration_ref: agent.id, root_path: rootPath });
  // The same folder by another way: another computer that offers the same NAS, or the
  // NAS by SMB and by SFTP. It is one place, whatever the two are called. Two places
  // in one folder of one agent are its user's to choose, and count as one provider.
  const ids = await adapter.folderIds();
  const twin = others.find((o) => {
    const theirs = domainOfRow(o).folders ?? [];
    if (o.id === except || (o.integration_ref === agent.id && o.root_path.split("/")[0] === folder.name) || !theirs.some((x) => ids.includes(x))) return false;
    // Of several in one folder that move to another agent one by one, each keeps a place of its
    // own. That can be told only where the two are the same folder, and not one in the other.
    const place = o.root_path.split("/").slice(1).join("/");
    return !except || theirs[0] !== ids[0] || !place || !under || inside(place, under) || inside(under, place);
  });
  if (twin) throw new CustodyError(409, "same_place", `That is the folder "${twin.label}" already uses, reached another way. Two connections to one folder keep one copy, not two`);
  return {
    ref: agent.id,
    rootPath,
    // All folders of one machine are lost together.
    domain: { provider: `home:${agent.id}`, account: folder.name, location: `home:${agent.id}`, folders: ids },
    readOnly: folder.readOnly,
    adapter,
  };
}
