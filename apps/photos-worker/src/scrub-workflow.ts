import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { listTenantIds } from "@saas/photos-db";
import type { Env } from "./env.js";
import { begin, scrubPages, type ScrubKind } from "./scrub.js";
import { wakeKeeper } from "./storage-client.js";

// The scrub Workflow (PX-15), one instance per tenant per run. The cron starts
// them: a full compare every Sunday, a 0.5% deep sample every day.

export const CRON_FULL = "0 3 * * SUN";
export const CRON_SAMPLE = "0 4 * * *";

export interface ScrubParams {
  tenantId: string;
  kind: ScrubKind;
}

/** Pages in a step, and steps in an instance: a Workflow has at most 1,024 steps. */
const PAGES = 10;
const STEPS = 1000;

export class ScrubWorkflow extends WorkflowEntrypoint<Env, ScrubParams> {
  async run(event: WorkflowEvent<ScrubParams>, step: WorkflowStep) {
    const { tenantId, kind } = event.payload;
    let at = await step.do("begin", async () => begin());
    for (let i = 1; at.after !== null && i <= STEPS; i++) {
      const from = at;
      at = await step.do(`pages ${i}`, { retries: { limit: 5, delay: "1 minute", backoff: "exponential" }, timeout: "15 minutes" }, () => scrubPages(this.env, tenantId, kind, from, PAGES));
    }
    return at;
  }
}

/** The cron: one scrub instance per tenant. */
export async function scheduledScrub(env: Env, cron: string): Promise<number> {
  if (!env.SCRUB) return 0;
  const kind: ScrubKind = cron === CRON_FULL ? "full" : "sample";
  const tenants = await listTenantIds(env);
  const day = new Date().toISOString().slice(0, 10);
  for (const tenantId of tenants) {
    await env.SCRUB.create({ id: `${tenantId}-${kind}-${day}`, params: { tenantId, kind } }).catch(() => undefined);
    // It looks by itself once it was ever woken; this is for a tenant from before there was one.
    await wakeKeeper(env.STORAGE_HUB_WORKER, tenantId, `scrub_${tenantId}_${day}`);
  }
  return tenants.length;
}
