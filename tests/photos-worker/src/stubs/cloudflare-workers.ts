// Test stand-in for the `cloudflare:workers` runtime module.
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- mirrors the runtime generic
export abstract class WorkflowEntrypoint<Env = unknown, _Params = unknown> {
  constructor(
    protected readonly ctx: unknown,
    protected readonly env: Env,
  ) {}
}
export type WorkflowEvent<T> = { payload: T; timestamp: Date; instanceId: string };
export type WorkflowStep = { do<T>(name: string, fn: () => Promise<T>): Promise<T> };
export abstract class DurableObject<Env = unknown> {
  constructor(
    protected readonly ctx: { storage: unknown },
    protected readonly env: Env,
  ) {}
}
