// Pure helpers for the AI page (ai-integrations design §3). No React, so they
// are unit-tested in tests/web-console-next.

import { AI_TASKS, type AiConnection, type AiLibrarySettings, type AiProviderField, type AiProviderManifest, type AiTask, type Person } from "@saas/contracts/photos-ai";

export const TASK_LABEL: Record<AiTask, string> = { caption: "Captions and tags", ocr: "Text in photos", faces: "People" };
export const TASK_HELP: Record<AiTask, string> = {
  caption: "A sentence about each photo, and words to find it by.",
  ocr: "Reads signs, receipts and screenshots, so you can search for what they say.",
  faces: "Finds faces and groups the photos of each person.",
};

export const KIND_LABEL: Record<AiProviderManifest["kind"], string> = { self_hosted: "Your own server", hosted: "Hosted model", rented_gpu: "Rented GPU" };

/** The field of a provider at home: which agent reaches it. Chosen from those there are, and not typed. */
export const AGENT_FIELD = "agentId";

export interface AiForm {
  label: string;
  values: Record<string, string>;
  models: Partial<Record<AiTask, string>>;
  cap: string;
}
export const EMPTY_AI_FORM: AiForm = { label: "", values: {}, models: {}, cap: "" };

/** What a field holds now: what was typed, or a choice's first option. */
export const fieldValue = (f: AiProviderField, values: Record<string, string>): string => values[f.key] ?? f.options?.[0]?.value ?? "";

/** The fields to show for what is chosen so far. */
export function visibleFields(m: AiProviderManifest, values: Record<string, string>): AiProviderField[] {
  return m.fields.filter((f) => {
    const on = f.when && m.fields.find((x) => x.key === f.when!.key);
    return !f.when || (on !== undefined && f.when.in.includes(fieldValue(on as AiProviderField, values)));
  });
}

/** What to send, or what is still missing. */
export function aiRequest(m: AiProviderManifest, f: AiForm): { fields: Record<string, string>; monthlyCallCap: number | null } | { problems: string[] } {
  const problems: string[] = [];
  const fields: Record<string, string> = {};
  for (const x of visibleFields(m, f.values)) {
    const v = fieldValue(x, f.values).trim();
    if (v) fields[x.key] = v;
    else if (x.required && x.key === AGENT_FIELD) problems.push("Choose the computer that runs the server.");
    else if (x.required) problems.push(`Enter the ${/^[A-Z]{2}/.test(x.label) ? x.label : x.label.charAt(0).toLowerCase() + x.label.slice(1)}.`);
  }
  if (fields.url && !/^https:\/\//i.test(fields.url)) problems.push("The address must start with https://.");
  const cap = f.cap.trim();
  if (cap && !/^\d{1,9}$/.test(cap)) problems.push("The monthly limit is a whole number of calls, or empty for no limit.");
  return problems.length ? { problems } : { fields, monthlyCallCap: cap ? Number(cap) : null };
}

/** The tasks a connection passed. */
export const worksFor = (c: AiConnection): AiTask[] => AI_TASKS.filter((t) => c.tasks[t]?.ok);

export function connectionStatus(c: AiConnection): { label: string; tone: "success" | "secondary" | "destructive" } {
  if (c.state === "paused") return { label: "Paused", tone: "secondary" };
  if (c.tripped === "auth") return { label: "Refused its key", tone: "destructive" };
  if (c.monthlyCallCap !== null && c.callsThisMonth >= c.monthlyCallCap) return { label: "At its monthly limit", tone: "secondary" };
  if (c.tripped) return { label: "Not answering", tone: "destructive" };
  if (worksFor(c).length === 0) return { label: "Not ready", tone: "secondary" };
  return { label: "Working", tone: "success" };
}

/** Connections in the routes that nobody agreed to yet: where previews would newly go. */
export function newPlaces(routes: AiLibrarySettings["routes"], consents: AiLibrarySettings["consents"], connections: AiConnection[]): AiConnection[] {
  const used = new Set(Object.values(routes).flat());
  return connections.filter((c) => used.has(c.id) && !consents[c.id]);
}

export function consentText(places: AiConnection[]): string {
  const names = places.map((c) => `${c.label} (${c.sendsTo})`);
  const list = names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return `Previews of this library's photos will be sent to ${list}. Originals never are, and neither is where or when a photo was taken.`;
}

export function progressText(p: { queued: number; done: number; failed: number; skipped: number } | undefined): string {
  if (!p) return "No photos yet";
  const parts = [`${p.done.toLocaleString("en-US")} done`];
  if (p.queued) parts.push(`${p.queued.toLocaleString("en-US")} waiting`);
  if (p.failed) parts.push(`${p.failed.toLocaleString("en-US")} failed`);
  if (p.skipped) parts.push(`${p.skipped.toLocaleString("en-US")} skipped`);
  return parts.join(", ");
}

/** A friendly line for an API error code from this page. */
export function aiErrorMessage(e: { code?: string | undefined; message: string; details?: Record<string, unknown> | undefined }): string {
  switch (e.code) {
    case "connection_check_failed": {
      const why = [...new Set(Object.values((e.details?.tasks ?? {}) as Record<string, string | null>).filter(Boolean))];
      return why.length ? `That model could not be used. ${why.join(". ")}.` : "That model could not be used.";
    }
    case "validation_failed": {
      const why = Object.values((e.details?.fields ?? {}) as Record<string, string[]>).flat();
      return why.length ? `${e.message}: ${why.join(", ")}.` : e.message;
    }
    case "forbidden":
      return e.message || "You cannot change this.";
    default:
      return e.message;
  }
}

/** "gemma4 (openai-compatible)" for "openai-compatible:gemma4". */
export function modelName(modelId: string): string {
  const at = modelId.indexOf(":");
  return at < 0 ? modelId : `${modelId.slice(at + 1)} (${modelId.slice(0, at)})`;
}

export const personLabel = (p: Pick<Person, "name">): string => p.name || "someone without a name";

/** What a merge does; the first one picked is kept. */
export function mergeText(people: Pick<Person, "name">[]): string {
  const name = people.map((p) => p.name).find(Boolean);
  const other = people[0]?.name && people.slice(1).some((p) => p.name && p.name !== people[0]!.name);
  return `All their photos will be together${name ? ` under “${name}”` : ""}.${other ? " The other names are dropped." : ""} This cannot be undone.`;
}
