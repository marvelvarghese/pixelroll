import { toImmichId } from "@saas/contracts/immich-ids";
import type { ImmichServerRow, TenantContext } from "@saas/photos-db";
import type { Env } from "../env.js";
import { ImmichError } from "./http.js";
import { NativeError } from "./native.js";
import type { ServerRequest } from "./surface.js";
import { doorOf, enter, PASS_COOKIE, unlock, visitorPage, type Visitor } from "./visitor.js";

// What someone sees who opens a link the Immich app made: `/share/<key>`, or
// `/s/<words>` (PXK-5). A plain page, without scripts: the photos, larger when
// they are opened, and a question for the password where there is one.

export const SHARE_PAGE_RE = /^\/(share|s)\/([^/]{1,300})$/;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`).replace(/&#38;/g, "&amp;");

const STYLE = `:root{color-scheme:light dark}body{font:16px/1.5 system-ui,sans-serif;margin:0 auto;max-width:1200px;padding:24px 16px}h1{font-size:1.5rem;line-height:1.25;margin:0;overflow-wrap:anywhere}p{margin:8px 0 24px}
ul{display:grid;gap:4px;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));list-style:none;margin:0;padding:0}img{aspect-ratio:1;background:#8883;display:block;object-fit:cover;width:100%}a:focus-visible,button:focus-visible,input:focus-visible{outline:3px solid #2563eb;outline-offset:2px}
label{display:block;margin-bottom:4px}input,button{border:1px solid #888;border-radius:6px;box-sizing:border-box;font:inherit;min-height:44px;padding:8px 12px}input{max-width:320px;width:100%}button{background:#1d4ed8;border-color:#1d4ed8;color:#fff;cursor:pointer;margin-top:12px}.wrong{color:light-dark(#b91c1c,#fca5a5)}.more{display:inline-block;margin-top:24px;padding:10px 0}`;

function html(status: number, title: string, head: string, body: string, headers: Record<string, string> = {}): Response {
  const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${esc(title)}</title>${head}<style>${STYLE}</style></head><body><main>${body}</main></body></html>`;
  return new Response(page, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "x-robots-tag": "noindex, nofollow", "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'", ...headers,
    },
  });
}

const gone = () => html(404, "Link not found", "", "<h1>This link does not work</h1><p>It may have expired or been deleted. Ask whoever sent it for a new one.</p>");

const passwordForm = (wrong?: string) =>
  html(
    wrong ? 401 : 200, "Password needed", "",
    `<h1>This link has a password</h1><p>Whoever sent you the link can tell you what it is.</p><form method="post"><label for="p">Password</label><input id="p" name="password" type="password" autocomplete="off" required autofocus${wrong ? ' aria-describedby="w" aria-invalid="true"' : ""}>${wrong ? `<p class="wrong" id="w" role="alert">${esc(wrong)}</p>` : "<br>"}<button>Show photos</button></form>`,
  );

async function gallery(r: ServerRequest, v: Visitor, base: string): Promise<Response> {
  const page = await visitorPage(r, v, r.url.searchParams.get("cursor"));
  const q = v.link.slug ? `slug=${encodeURIComponent(v.link.slug)}` : `key=${v.key}`;
  const file = (id: string, rest: string) => `${base}/api/assets/${toImmichId(id)}/${rest}${rest.includes("?") ? "&" : "?"}${q}`;
  const title = v.view.title ?? "Shared photos";
  const about = v.view.description || `${v.view.assetCount} shared photos & videos`;
  const cover = v.view.coverAssetId ?? page.assets[0]?.id;
  // Who asked for a password would not want its photos in a chat's preview.
  const tags = v.pass
    ? ""
    : `<meta name="description" content="${esc(about)}" /><meta property="og:type" content="website" /><meta property="og:title" content="${esc(title)}" /><meta property="og:description" content="${esc(about)}" />${cover ? `<meta property="og:image" content="${esc(r.url.origin + file(cover, "thumbnail?size=preview"))}" />` : ""}`;
  const items = page.assets.map((a, i) => {
    const what = `${a.kind === "video" ? "Video" : "Photo"} ${a.name ? a.name : i + 1}`;
    return `<li><a href="${esc(file(a.id, a.kind === "video" ? "video/playback" : "thumbnail?size=preview"))}"><img loading="lazy" alt="${esc(what)}" src="${esc(file(a.id, "thumbnail"))}"></a></li>`;
  });
  return html(200, title, tags, `<h1>${esc(title)}</h1><p>${esc(about)}</p>${items.length ? `<ul>${items.join("")}</ul>` : "<p>There are no photos here yet.</p>"}${page.cursor ? `<a class="more" href="?cursor=${encodeURIComponent(page.cursor)}">More photos</a>` : ""}`);
}

export async function sharePage(request: Request, env: Env, found: { server: ImmichServerRow; ctx: TenantContext } | null, [, by, given]: RegExpExecArray): Promise<Response> {
  if (!["GET", "HEAD", "POST"].includes(request.method)) return new Response(null, { status: 405, headers: { allow: "GET, POST" } });
  if (!found) return gone();
  if (found.server.state === "paused") return html(503, "Paused", "", "<h1>These photos are not available now</h1><p>Their server is paused. Try again later.</p>", { "retry-after": "3600" });
  const url = new URL(request.url);
  const base = url.pathname.slice(0, url.pathname.lastIndexOf(`/${by}/`));
  const r: ServerRequest = { request, env, server: found.server, ctx: found.ctx, path: "", params: {}, op: { need: "any", status: 200, link: true }, url };
  try {
    const name = decodeURIComponent(given!);
    const door = (await doorOf(r, by === "s" ? { slug: name } : { key: name }))!;
    if (request.method === "POST") {
      const password = await request.formData().then((f) => f.get("password"), () => null);
      const { cookie } = await unlock(r, door, typeof password === "string" ? password : "");
      return new Response(null, { status: 303, headers: { location: `${url.pathname}`, "set-cookie": passCookie(cookie, base), "cache-control": "no-store" } });
    }
    return await gallery(r, await enter(r, door), base);
  } catch (err) {
    if (err instanceof URIError) return gone();
    if (err instanceof ImmichError) {
      if (err.message === "Password required") return passwordForm();
      if (request.method === "POST" && err.message !== "Invalid share key") return passwordForm(err.status === 401 ? "That is not the password. Try again." : err.message);
      if (err.status < 500) return gone();
      return html(503, "Try again", "", "<h1>These photos cannot be shown right now</h1><p>Try again in a moment.</p>", { "retry-after": "30" });
    }
    if (err instanceof NativeError) return err.status < 500 ? (request.method === "POST" ? passwordForm("That is not the password. Try again.") : gone()) : html(503, "Try again", "", "<h1>These photos cannot be shown right now</h1><p>Try again in a moment.</p>", { "retry-after": "30" });
    throw err;
  }
}

/** For this server only, and gone when the browser closes; the pass in it ends by itself. */
export const passCookie = (value: string, base: string) => `${PASS_COOKIE}=${value}; Path=${base || "/"}; HttpOnly; Secure; SameSite=Lax`;
