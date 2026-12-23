import type { Env } from "./env.js";
import { route } from "./router.js";
import { scheduledAi } from "./ai/enqueue.js";
import { sweepJobs } from "./jobs.js";
import { sweepUnencrypted } from "./encryption.js";
import { sweepTrash } from "./trash.js";
import { CRON_SAMPLE, scheduledScrub } from "./scrub-workflow.js";

export { AiRunner } from "./ai/ai-runner.js";
export { PeopleIndex } from "./ai/people-index.js";
export { AssetPipeline } from "./pipeline.js";
export { ScrubWorkflow } from "./scrub-workflow.js";

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return route(request, env, ctx);
  },
  async scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(scheduledScrub(env, event.cron));
    if (event.cron === CRON_SAMPLE) {
      ctx.waitUntil(sweepJobs(env));
      ctx.waitUntil(sweepTrash(env));
      ctx.waitUntil(sweepUnencrypted(env));
      ctx.waitUntil(scheduledAi(env));
    }
  },
} satisfies ExportedHandler<Env>;
