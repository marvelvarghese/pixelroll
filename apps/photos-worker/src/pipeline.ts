import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { pingDb } from "@saas/photos-db";
import type { Env } from "./env.js";

export interface PipelineParams {
  org: string;
  requestedBy: string;
}

/**
 * The asset pipeline Workflow, bound as ASSET_PIPELINE. PX1 proved it runs on
 * this account; PX-14 gives it its steps (EXIF, thumbnails and previews,
 * derived files to .photos/, replica commit). The class name and binding stay.
 */
export class AssetPipeline extends WorkflowEntrypoint<Env, PipelineParams> {
  async run(event: WorkflowEvent<PipelineParams>, step: WorkflowStep) {
    const control = await step.do("ping control shard", async () => {
      if (!this.env.DB_CONTROL) return { ok: false };
      return { ok: true, latencyMs: await pingDb(this.env.DB_CONTROL) };
    });
    return { org: event.payload.org, control, finishedAt: Date.now() };
  }
}
