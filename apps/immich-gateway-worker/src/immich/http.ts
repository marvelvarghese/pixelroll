// Immich's wire conventions (immich-server design §2): bodies are bare JSON
// (no envelope), and an error is `{ message }` with its status.

export function immichError(status: number, message: string, headers: Record<string, string> = {}): Response {
  return Response.json({ message }, { status, headers });
}

export function immichJson(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers });
}

/** A request's JSON object; anything else is an empty one. */
export async function bodyOf(request: Request): Promise<Record<string, unknown>> {
  const b: unknown = await request.json().catch(() => null);
  return b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : {};
}

/** A yes or no in a query; undefined when it is not asked. */
export function flag(q: URLSearchParams, name: string): boolean | undefined {
  const v = q.get(name);
  if (v === null || v === "") return undefined;
  if (v !== "true" && v !== "false") throw new ImmichError(400, `${name}: true or false`);
  return v === "true";
}

/** Thrown by a handler to answer with an error. */
export class ImmichError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
  }
}
