import type { Env } from "./env.js";
import { route } from "./router.js";
import { scheduledDeletions } from "./services/deletion.js";

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return route(request, env, (work) => ctx.waitUntil(work));
  },
  async scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(scheduledDeletions(env, new Date(event.scheduledTime)));
  },
} satisfies ExportedHandler<Env>;

// perf(db): reverted to per-request DB client (task 0134 connection reuse rolled back).
