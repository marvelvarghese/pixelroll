import type { Env } from "./env.js";
import { route } from "./router.js";

export { ConnectionGovernor } from "./connection-governor.js";
export { PoolLedger } from "./pool-ledger.js";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return route(request, env);
  },
} satisfies ExportedHandler<Env>;
