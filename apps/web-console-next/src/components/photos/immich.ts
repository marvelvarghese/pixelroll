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
    "Sign in with your PixelRoll email and password, or with “Login with OAuth”.",
    "Turn on backup to send your phone's photos to your PixelRoll library.",
  ];
}

export function slugPreview(name: string): string {
  return name.toLowerCase().normalize("NFKD").replace(/[^\w\s-]/g, "").trim().replace(/[\s_]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
}
