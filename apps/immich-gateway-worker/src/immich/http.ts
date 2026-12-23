// Immich's wire conventions (immich-server design §2): bodies are bare JSON
// (no envelope), and an error is `{ message }` with its status.

export function immichError(status: number, message: string, headers: Record<string, string> = {}): Response {
  return Response.json({ message }, { status, headers });
}

export function immichJson(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers });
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
