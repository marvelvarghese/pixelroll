// Pure helpers for the Immich servers page (PX-17).
import qrcode from "qrcode-generator";
import type { PhotosLibrary } from "@saas/contracts/photos";
import type { ImmichServer, ImmichServerChoices, ImmichSession, PublicMember } from "@saas/sdk";

/** The QR code for a server URL, as a grid of dark (true) and light modules. */
export function qrModules(text: string): boolean[][] {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => qr.isDark(r, c)));
}

/** One SVG path for the dark modules, for a crisp, scalable code. */
export function qrPath(modules: boolean[][]): string {
  let d = "";
  modules.forEach((row, y) => row.forEach((dark, x) => dark && (d += `M${x} ${y}h1v1h-1z`)));
  return d;
}

/** The steps the official app needs, in order. */
export function appSteps(url: string, appVersion: string): string[] {
  return [
    `Install the Immich app (version ${appVersion.replace(/^v/, "")} or the same major) from the App Store or Google Play.`,
    `Open it and enter this server address: ${url}. After signing out, enter all of it again: the app keeps only its first part.`,
    "Sign in with “Sign in with PixelRoll”, or with your email and an app password from this page.",
    "Turn on backup to send your phone's photos to your PixelRoll library.",
  ];
}

export function slugPreview(name: string): string {
  return name.toLowerCase().normalize("NFKD").replace(/[^\w\s-]/g, "").trim().replace(/[\s_]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
}

/** The app's OAuth request, as the gateway sent the browser here; null if it is not one. */
export function readAuthorizeRequest(search: string): { server: string; redirectUri: string; state?: string; codeChallenge?: string } | null {
  const q = new URLSearchParams(search);
  const server = q.get("server") ?? "";
  const redirectUri = q.get("redirect_uri") ?? "";
  if (!/^[a-z0-9][a-z0-9-]{2,39}$/.test(server) || redirectUri !== "app.immich:///oauth-callback") return null;
  const out: { server: string; redirectUri: string; state?: string; codeChallenge?: string } = { server, redirectUri };
  const state = q.get("state");
  const challenge = q.get("code_challenge");
  if (state) out.state = state;
  if (challenge) out.codeChallenge = challenge;
  return out;
}

// ── servers (PXK-4) ─────────────────────────────────────────────────────────

const count = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** A library as the person choosing knows it: everyone's own is called the same. */
export const libraryLabel = (l: Pick<PhotosLibrary, "name" | "role"> & Partial<Pick<PhotosLibrary, "encryption">>): string =>
  (l.role === "owner" ? `${l.name} (yours)` : `${l.name} (shared with you${l.role === "viewer" ? ", to look at" : ""})`) + (l.encryption ? ". Encrypted, so the Immich app cannot show it" : "");

export interface PersonChoice {
  userId: string;
  label: string;
  /** What they are in the workspace. */
  role: string;
}

/**
 * The workspace's people, for choosing who a server is for: by the name they gave,
 * or else by their address, which is known once they have signed in to the server.
 */
export function peopleChoices(members: Pick<PublicMember, "subjectId" | "subjectType" | "status" | "roles" | "displayName">[], known: NonNullable<ImmichServer["members"]> = [], me?: string | null): PersonChoice[] {
  const email = new Map(known.map((k) => [k.userId, k.email]));
  return members
    .filter((m) => m.subjectType === "user" && m.status === "active")
    .map((m) => ({ userId: m.subjectId, label: m.subjectId === me ? "You" : (m.displayName ?? email.get(m.subjectId) ?? m.subjectId), role: m.roles.find((r) => r.scopeKind === "organization")?.role ?? "member" }));
}

export interface ServerForm {
  name: string;
  libraryIds: string[];
  access: "everyone" | "members";
  /** Who is chosen, and as what in the Immich app. */
  people: Record<string, "admin" | "user">;
}

/** Whoever makes a server is on it, as its admin. Not chosen for it: libraries that are encrypted, which a server cannot have. */
export const newServerForm = (libraries: Pick<PhotosLibrary, "id" | "encryption">[], me?: string | null): ServerForm => ({ name: "", libraryIds: libraries.filter((l) => !l.encryption).map((l) => l.id), access: "everyone", people: me ? { [me]: "admin" } : {} });

export const formOf = (s: ImmichServer): ServerForm => ({
  name: s.name,
  libraryIds: s.libraryIds,
  access: s.access,
  people: Object.fromEntries((s.members ?? []).filter((m) => m.chosen).map((m) => [m.userId, m.role])),
});

/** What is wrong with a form, in words; empty when it can be sent. */
export function formProblems(f: ServerForm): string[] {
  return [
    ...(f.name.trim() ? [] : ["Give the server a name."]),
    ...(f.libraryIds.length ? [] : ["Choose at least one library."]),
    ...(f.access === "members" && Object.keys(f.people).length === 0 ? ["Choose at least one person, or let everyone in."] : []),
  ];
}

const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

/** Only what was changed, so that saving a name does not undo what someone else chose meanwhile. */
export function formPatch(s: ImmichServer, f: ServerForm): ImmichServerChoices {
  const was = formOf(s);
  const people = Object.entries(f.people);
  return {
    ...(f.name.trim() === was.name ? {} : { name: f.name.trim() }),
    ...(same(f.libraryIds, was.libraryIds) ? {} : { libraryIds: f.libraryIds }),
    ...(f.access === was.access ? {} : { access: f.access }),
    ...(people.length === Object.keys(was.people).length && people.every(([id, role]) => was.people[id] === role) ? {} : { members: people.map(([userId, role]) => ({ userId, role })) }),
  };
}

/** Who loses their place, for asking first. */
export function leftOut(s: ImmichServer, f: ServerForm): number {
  if (f.access === "everyone") return 0;
  return (s.members ?? []).filter((m) => !f.people[m.userId]).length;
}

/** One line under a server's name in the list. */
export function serverSummary(s: ImmichServer): string {
  const who = s.access === "everyone" ? "Everyone in the workspace" : count((s.members ?? []).filter((m) => m.chosen).length, "person", "people");
  return [count(s.libraryIds.length, "library", "libraries"), ...(s.canManage ? [who, count(s.devices ?? 0, "device", "devices")] : [])].join(" · ");
}

/** "Pixel 9, Android, app 4.0.1" */
export const deviceLabel = (d: Pick<ImmichSession, "deviceType" | "deviceOs" | "appVersion">): string =>
  [d.deviceType, d.deviceOs, d.appVersion && `app ${d.appVersion}`].filter(Boolean).join(", ") || "Device";

export function immichErrorMessage(code: string | undefined, fallback: string): string {
  switch (code) {
    case "hostname_taken":
      return `${fallback}.`.replace(/\.\.$/, ".");
    case "library_not_in_workspace":
      return "You can add only libraries you are in.";
    case "forbidden":
      return "Only an owner or admin of this workspace can change its Immich servers.";
    case "feature_off":
      return "Custom domains are not turned on here.";
    case "tenant_not_found":
      return "Open Photos once to set it up for this workspace, then try again.";
    default:
      return fallback;
  }
}
