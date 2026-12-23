// Pure helpers for home agents in the console (PXG-3): what one is, in words.
// No React, so tests/web-console-next can hold them to it.

import type { AgentFolder, HomeAgent } from "@saas/contracts/agents";
import type { StorageConnection } from "@saas/contracts/photos";
import type { Choice } from "./page-parts";
import { plural } from "./storage";

export const GUIDE = "https://github.com/marvelvarghese/pixelroll/blob/main/docs/home-agent.md";

export const agentsPath = (slug: string): string => `/orgs/${slug}/storage/agents`;

export function agentStatus(a: HomeAgent): { label: string; tone: "success" | "secondary" | "warning" } {
  if (a.online) return { label: "Connected", tone: "success" };
  // Paired, and never run: there is something left to do at the computer.
  return a.lastSeenAt ? { label: "Not connected", tone: "warning" } : { label: "Not started yet", tone: "secondary" };
}

const SYSTEMS: Record<string, string> = { linux: "Linux", darwin: "macOS", windows: "Windows", freebsd: "FreeBSD" };
const CHIPS: Record<string, string> = { amd64: "Intel or AMD", arm64: "ARM", arm: "ARM, 32-bit" };

/** "Linux (ARM), version 1.0.0"; empty for one that said nothing yet. */
export function agentRuns(a: Pick<HomeAgent, "system" | "version">): string {
  const [os, chip] = (a.system ?? "").split("-");
  const on = os && SYSTEMS[os] ? `${SYSTEMS[os]}${chip && CHIPS[chip] ? ` (${CHIPS[chip]})` : ""}` : "";
  return [on, a.version && a.version !== "unknown" ? `version ${a.version}` : ""].filter(Boolean).join(", ");
}

const KINDS: Record<AgentFolder["kind"], string> = { local: "On the computer", smb: "Network share", sftp: "SFTP server" };
export const folderText = (f: AgentFolder): string => `${KINDS[f.kind]}${f.readOnly ? ", only to read" : ""}`;

/** The address of the API, which the agent is told on the computer. */
export const pairCommand = (api: string): string => `pixelroll-agent pair --server ${api.replace(/\/+$/, "")}`;

/** How a folder is named in a form: an agent's id has no slash, and neither has a folder's name. */
export const folderValue = (agentId: string, folder: string): string => `${agentId}/${folder}`;
export function readFolder(value: string): { agentId: string; folder: string } | null {
  const [agentId, folder] = value.split("/");
  return agentId && folder ? { agentId, folder } : null;
}

/** Every folder of every agent, those that can be chosen now first. */
export function folderChoices(agents: HomeAgent[]): Choice<string>[] {
  return [...agents]
    .sort((a, b) => Number(b.online) - Number(a.online))
    .flatMap((a) =>
      a.folders.map((f) => ({
        value: folderValue(a.id, f.name),
        label: `${f.name} on ${a.name}`,
        help: !a.online ? `${a.name} is not connected now. Start the agent there first.` : f.readOnly ? `${folderText(f)}. PixelRoll stores no photos in it.` : folderText(f),
        disabled: !a.online,
      })),
    );
}

export const storageOn = (agentId: string, all: StorageConnection[]): StorageConnection[] => all.filter((c) => c.agentId === agentId && c.state !== "removed");

/** What revoking does. `there` is null when that could not be read. */
export function revokeText(a: HomeAgent, there: StorageConnection[] | null): string {
  const now = "The agent can do nothing more from this moment, and anything it is doing is cut off.";
  if (!there) return `${now} Files on the computer stay there. PixelRoll cannot reach them until you connect them through another agent.`;
  if (there.length === 0) return `${now} Files on the computer stay as they are.`;
  const names = there.map((c) => `“${c.label}”`).join(", ");
  return `${now} The files of ${names} stay on the computer, but PixelRoll cannot reach ${there.length === 1 ? "that storage" : `those ${plural(there.length, "storage", "storages")}`} until you reconnect it through another agent. Photos without another copy cannot be opened until then.`;
}
