export function successResponse<T>(data: T, requestId: string, status = 200): Response {
  return Response.json({ data, meta: { requestId, cursor: null } }, { status });
}

export function errorResponse(
  code: string,
  message: string,
  status: number,
  requestId: string,
  details?: Record<string, unknown>,
): Response {
  return Response.json({ error: { code, message, details: details ?? {}, requestId } }, { status });
}

export function requestIdOf(request: Request): string {
  return request.headers.get("x-request-id") ?? `req_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`;
}
