import { AgentSession } from "./agent-session.js";
import { ConnectionGovernor } from "./connection-governor.js";
import type { Env } from "./env.js";
import { agentIsBack } from "./home-agent.js";
import { scheduledCheck } from "./probe.js";
import { route } from "./router.js";

ConnectionGovernor.check = scheduledCheck;
AgentSession.arrived = agentIsBack;

export { AgentSession, ConnectionGovernor };
export { FileIndexer } from "./file-indexer.js";
export { PoolLedger } from "./pool-ledger.js";
export { TransferQueue } from "./transfer-queue.js";
export { UploadSession } from "./upload-session.js";
export { PlacementKeeper } from "./keeper.js";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return route(request, env);
  },
} satisfies ExportedHandler<Env>;
