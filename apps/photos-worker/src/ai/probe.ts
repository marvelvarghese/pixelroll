import type { AiTask, AiTaskStatus } from "@saas/contracts/photos-ai";
import { AT_HOME } from "./at-home.js";
import { askModel, ModelError, type Answer, type FetchLike } from "./model-calls.js";
import { targetOf, type Provider } from "./providers.js";
import { faceSample, TEXT_IN_SAMPLE, textSample } from "./samples.js";

// Probe on connect (ai-integrations design §4, PXI-1): each task is tried on a
// bundled picture, and the connection can do what the answers show, not what
// the provider or the person says.

/** A task's status as stored; `variant` is which way of asking was accepted. */
export type StoredStatus = AiTaskStatus & { variant?: number };

const PROBE_TIMEOUT_MS = 90_000;

/** Did the answer show the task was done? */
function passed(a: Answer): boolean {
  if (a.task === "caption") return a.caption.length > 0;
  if (a.task === "ocr") return a.text.replace(/\s/g, "").includes(TEXT_IN_SAMPLE);
  return a.faces.length > 0;
}

/** Our words for what went wrong, for the person who can mend it. */
export function explain(err: unknown): string {
  switch (err instanceof ModelError ? err.code : "unavailable") {
    case "auth":
      return "It refused the key, or the key is not allowed to do this";
    case "no_credit":
      return "The account has no credit left";
    case "model_not_found":
      return "It does not have that model";
    case "throttled":
      return "It is limiting requests right now";
    case "bad_request":
      return "It did not accept a picture; the model may not take images";
    case "bad_answer":
      return "Its answer could not be read";
    case "refused":
      return "The model declined to answer";
    default:
      return "It did not answer; it may still be starting";
  }
}

export type Spend = () => Promise<boolean>;

/** Tries one task. `spend` counts each call against the monthly cap first. */
export async function probeTask(p: Provider, endpoint: string, secrets: Record<string, string>, model: string, task: AiTask, spend: Spend, fetchFn?: FetchLike): Promise<{ status: StoredStatus; error: unknown; capped?: boolean }> {
  const at = () => new Date().toISOString();
  const jpeg = task === "faces" ? faceSample() : textSample();
  let failure: unknown = null;
  for (let variant = 0; variant < p.variants.length; variant++) {
    if (!(await spend())) return { status: { ok: false, model, latencyMs: null, error: "The monthly call limit is used up", at: at() }, error: null, capped: true };
    const started = Date.now();
    try {
      const answer = await askModel(targetOf(p, endpoint, secrets, model, variant), task, jpeg, fetchFn, PROBE_TIMEOUT_MS);
      const latencyMs = Date.now() - started;
      if (passed(answer)) return { status: { ok: true, model, latencyMs, error: null, at: at(), variant }, error: null };
      return { status: { ok: false, model, latencyMs, error: task === "ocr" ? "It did not read the test text correctly" : "It did not find what is in the test picture", at: at() }, error: null };
    } catch (err) {
      failure = err;
      // Asking another way only helps when the way of asking was refused.
      if (!(err instanceof ModelError && (err.code === "bad_request" || err.code === "bad_answer"))) break;
    }
  }
  return { status: { ok: false, model, latencyMs: null, error: p.manifest.id === AT_HOME && failure instanceof ModelError && failure.code === "auth" ? "The home agent was revoked; pair it again and add the connection anew" : explain(failure), at: at() }, error: failure };
}
