import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import type { Env } from "./env.js";
import { probeImages, probeShard } from "./probes.js";

export interface PipelineParams {
  org: string;
  requestedBy: string;
}

/**
 * The PX-2 spike's one Workflow: proves a durable, multi-step pipeline runs on
 * this account with the index shard and the Images binding reachable from its
 * steps. PX-14 replaces the steps with EXIF, thumbnails, previews and the
 * replica commit; the class name and binding stay.
 */
export class AssetPipeline extends WorkflowEntrypoint<Env, PipelineParams> {
  async run(event: WorkflowEvent<PipelineParams>, step: WorkflowStep) {
    const shard = await step.do("probe index shard", async () => {
      const r = await probeShard(this.env);
      return { ok: r.ok, latencyMs: r.latencyMs ?? null, error: r.error ?? null };
    });
    const images = await step.do("probe images binding", async () => {
      const r = await probeImages(this.env);
      return { ok: r.ok, latencyMs: r.latencyMs ?? null, error: r.error ?? null };
    });
    return { org: event.payload.org, shard, images, finishedAt: Date.now() };
  }
}
