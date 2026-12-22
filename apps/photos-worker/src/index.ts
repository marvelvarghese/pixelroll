import type { Env } from "./env.js";
import { route } from "./router.js";
import { scheduledScrub } from "./scrub-workflow.js";

export { AssetPipeline } from "./pipeline.js";
export { ScrubWorkflow } from "./scrub-workflow.js";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return route(request, env);
  },
  async scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(scheduledScrub(env, event.cron));
  },
} satisfies ExportedHandler<Env>;
