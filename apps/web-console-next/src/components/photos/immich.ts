// Pure helpers for the Immich servers page (PX-17).
import qrcode from "qrcode-generator";

/** The QR code for a server URL, as a grid of dark (true) and light modules. */
export function qrModules(text: string): boolean[][] {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => qr.isDark(r, c)));
}

/** One SVG path for the dark modules, for a crisp, scalable code. */
export function qrPath(modules: boolean[][]): string {
  let d = "";
  modules.forEach((row, y) => row.forEach((dark, x) => dark && (d += `M${x} ${y}h1v1h-1z`)));
  return d;
}

/** The steps the official app needs, in order. */
export function appSteps(url: string, appVersion: string): string[] {
  return [
    `Install the Immich app (version ${appVersion.replace(/^v/, "")} or the same major) from the App Store or Google Play.`,
    `Open it and enter this server address: ${url}`,
    "Sign in with “Sign in with PixelRoll”, or with your email and an app password from this page.",
    "Turn on backup to send your phone's photos to your PixelRoll library.",
  ];
}

export function slugPreview(name: string): string {
  return name.toLowerCase().normalize("NFKD").replace(/[^\w\s-]/g, "").trim().replace(/[\s_]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
}

/** The app's OAuth request, as the gateway sent the browser here; null if it is not one. */
export function readAuthorizeRequest(search: string): { server: string; redirectUri: string; state?: string; codeChallenge?: string } | null {
  const q = new URLSearchParams(search);
  const server = q.get("server") ?? "";
  const redirectUri = q.get("redirect_uri") ?? "";
  if (!/^[a-z0-9][a-z0-9-]{2,39}$/.test(server) || redirectUri !== "app.immich:///oauth-callback") return null;
  const out: { server: string; redirectUri: string; state?: string; codeChallenge?: string } = { server, redirectUri };
  const state = q.get("state");
  const challenge = q.get("code_challenge");
  if (state) out.state = state;
  if (challenge) out.codeChallenge = challenge;
  return out;
}
