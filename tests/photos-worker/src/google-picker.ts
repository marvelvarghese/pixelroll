// Google's sign-in, its Photos Picker and its file servers, made from their
// documentation: nothing here was compared with the real ones.

export const FILES = "lh3.googleusercontent.com";

interface Theirs {
  id: string;
  name: string;
  body: Uint8Array;
  video?: boolean;
  status?: string;
  created?: string;
  base?: string;
}

/** What someone has in Google Photos, and how far they are with choosing. */
export const googlePhotos = () => ({ chosen: false, gone: false, revoked: false, items: [] as Theirs[], page: 100, sentTo: new Set<string>(), sessions: [] as string[], ended: [] as string[], hop: false, ranges: true });

/** Google's answer, or undefined for a request that is not to Google. */
export async function google(g: ReturnType<typeof googlePhotos>, u: string, init?: RequestInit): Promise<Response | undefined> {
  const url = new URL(u);
  const h = new Headers(init?.headers);
  if (h.get("authorization")?.includes("ya29")) g.sentTo.add(url.host);
  if (url.host === "oauth2.googleapis.com") {
    if (g.revoked) return Response.json({ error: "invalid_grant" }, { status: 400 });
    return Response.json({ access_token: "ya29", refresh_token: "1//refresh", expires_in: 3600, scope: "https://www.googleapis.com/auth/photospicker.mediaitems.readonly openid email", id_token: `x.${btoa(JSON.stringify({ email: "ann@example.com" }))}.x` });
  }
  if (url.host === "photospicker.googleapis.com") {
    if (h.get("authorization") !== "Bearer ya29") return Response.json({}, { status: 401 });
    const [, , what, id] = url.pathname.split("/");
    if (g.gone && (id || what === "mediaItems")) return Response.json({ error: { status: "NOT_FOUND" } }, { status: 404 });
    const session = (x: string) => ({ id: x, pickerUri: `https://photos.google.com/picker/${x}`, mediaItemsSet: g.chosen, ...(g.chosen ? {} : { pollingConfig: { pollInterval: "5.5s", timeoutIn: "1800s" } }) });
    if (what === "sessions" && init?.method === "POST") return g.sessions.push("s-1"), Response.json(session("s-1"));
    if (what === "sessions" && init?.method === "DELETE") return g.ended.push(id!), Response.json({});
    if (what === "sessions") return Response.json(session(id!));
    if (!g.chosen) return Response.json({ error: { status: "FAILED_PRECONDITION" } }, { status: 400 });
    const at = Number(url.searchParams.get("pageToken") ?? 0);
    const items = g.items.slice(at, at + g.page).map((i) => ({ id: i.id, createTime: i.created ?? "2019-03-02T08:00:00Z", type: i.video ? "VIDEO" : "PHOTO", mediaFile: { baseUrl: i.base ?? `https://${FILES}/${i.id}`, mimeType: i.video ? "video/quicktime" : "image/jpeg", filename: i.name, mediaFileMetadata: i.video ? { videoMetadata: { fps: 30, processingStatus: i.status ?? "READY" } } : {} } }));
    return Response.json({ mediaItems: items, ...(at + g.page < g.items.length ? { nextPageToken: String(at + g.page) } : {}) });
  }
  if (url.host === FILES) {
    if (h.get("authorization") !== "Bearer ya29") return new Response(null, { status: 403 });
    if (g.hop && !url.pathname.startsWith("/hop")) return new Response(null, { status: 302, headers: { location: `/hop${url.pathname}` } });
    const [id, how] = url.pathname.replace("/hop", "").slice(1).split("=");
    const i = g.items.find((x) => x.id === id);
    if (!i || how !== (i.video ? "dv" : "d")) return new Response(null, { status: 404 });
    const r = g.ranges ? /^bytes=(\d+)-(\d+)$/.exec(h.get("range") ?? "") : null;
    const body = r ? i.body.slice(Number(r[1]), Number(r[2]) + 1) : i.body;
    return new Response(body as BodyInit, { status: r ? 206 : 200, headers: { "content-length": String(body.byteLength) } });
  }
  return undefined;
}
