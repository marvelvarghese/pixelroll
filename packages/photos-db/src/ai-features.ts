import type { AiConnection, AiFeatures, AiTask, AiTaskStatus } from "@saas/contracts/photos-ai";
import type { ControlScope } from "./scope.js";

/** The tasks whose results have somewhere to go. */
export const BUILT_TASKS: readonly AiTask[] = ["caption", "ocr", "faces"];

// Which AI features a library has (ai-integrations design §2). One rule, used
// by photos-worker to run tasks and by the Immich gateway to tell the app: a
// task works when its library opted in, a connection in its route is active,
// that connection's last probe passed for the task, and someone agreed to
// previews going there. Reads the control shard only.

export interface AiConnectionRow {
  id: string;
  provider: string;
  integration_ref: string;
  label: string;
  endpoint: string;
  models: string;
  tasks: string;
  call_cap: number | null;
  state: "active" | "paused" | "removed";
  created_by: string;
  created_at: number;
  updated_at: number;
}

export interface AiConnectionView extends Omit<AiConnectionRow, "models" | "tasks"> {
  models: Partial<Record<AiTask, string>>;
  tasks: Partial<Record<AiTask, AiTaskStatus>>;
}

/** photos_library.ai_optin. An empty object, the default, is "off". */
export interface AiOptin {
  optedIn: boolean;
  routes: Partial<Record<AiTask, string[]>>;
  consents: Record<string, { sendsTo: string; by: string; at: string }>;
}

export function parseAiOptin(json: string | null | undefined): AiOptin {
  const v = JSON.parse(json || "{}") as Partial<AiOptin>;
  return { optedIn: v.optedIn === true, routes: v.routes ?? {}, consents: v.consents ?? {} };
}

export function parseAiConnection(r: AiConnectionRow): AiConnectionView {
  return { ...r, models: JSON.parse(r.models) as AiConnection["models"], tasks: JSON.parse(r.tasks) as AiConnection["tasks"] };
}

/** The connections a library chose for a task and still has, whether or not they can be asked now. */
export function aiRoute(optin: AiOptin, connections: Map<string, AiConnectionView>, task: AiTask): AiConnectionView[] {
  if (!optin.optedIn || !BUILT_TASKS.includes(task)) return [];
  return (optin.routes[task] ?? []).flatMap((id) => {
    const c = connections.get(id);
    return c && c.state !== "removed" && optin.consents[id] ? [c] : [];
  });
}

/** Those of them that may be asked to do it now, in order. */
export function aiWorks(optin: AiOptin, connections: Map<string, AiConnectionView>, task: AiTask): AiConnectionView[] {
  return aiRoute(optin, connections, task).filter((c) => c.state === "active" && c.tasks[task]?.ok);
}

export function featuresOf(optins: AiOptin[], connections: Map<string, AiConnectionView>): AiFeatures {
  const any = (task: AiTask) => optins.some((o) => aiWorks(o, connections, task).length > 0);
  return { smartSearch: false, ocr: any("ocr"), captions: any("caption"), faces: any("faces") };
}

/** The features of one library, or of several together (a virtual server's). */
export async function libraryFeatures(control: ControlScope, libraryIds: string[]): Promise<AiFeatures> {
  const libs = (await control.select<{ id: string; ai_optin: string }>("photos_library", {}, { columns: ["id", "ai_optin"] })).filter((l) => libraryIds.includes(l.id));
  const optins = libs.map((l) => parseAiOptin(l.ai_optin));
  if (!optins.some((o) => o.optedIn)) return featuresOf([], new Map());
  const rows = await control.select<AiConnectionRow>("photos_ai_connection", { state: "active" });
  return featuresOf(optins, new Map(rows.map((r) => [r.id, parseAiConnection(r)])));
}
