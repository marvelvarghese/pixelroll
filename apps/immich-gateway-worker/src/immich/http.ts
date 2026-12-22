// Immich's wire conventions (immich-server design §2): errors are
// `{ message, error, statusCode }`, bodies are bare JSON (no envelope).

const REASONS: Record<number, string> = {
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  409: "Conflict",
  413: "Payload Too Large",
  415: "Unsupported Media Type",
  500: "Internal Server Error",
  503: "Service Unavailable",
};

export function immichError(statusCode: number, message: string, headers: Record<string, string> = {}): Response {
  return Response.json({ message, error: REASONS[statusCode] ?? "Error", statusCode }, { status: statusCode, headers });
}

export function immichJson(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers });
}
