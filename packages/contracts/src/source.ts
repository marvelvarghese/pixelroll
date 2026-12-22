// The source of this deployment (pixelroll-open-source PXO-1).
//
// PixelRoll is AGPL-3.0: section 13 asks that everyone who uses a modified
// version over a network is offered its source. Every public surface (api-edge
// /health, the console footer, a virtual Immich server's /api/server/about)
// names it. A self-hosted fork that changes the code points SOURCE_URL (a
// Worker var; CONSOLE_SOURCE_URL for the console) at its own repository.

/** This repository: the default source link. */
export const DEFAULT_SOURCE_URL = "https://github.com/marvelvarghese/pixelroll";

/** The licence, as an SPDX identifier. */
export const LICENSE_SPDX = "AGPL-3.0-only";

/** The source link in force: `SOURCE_URL` when set to a non-empty string, else this repository's. */
export function sourceUrl(env: { SOURCE_URL?: string } | undefined): string {
  const v = env?.SOURCE_URL;
  return typeof v === "string" && v.trim() !== "" ? v.trim().replace(/\/+$/, "") : DEFAULT_SOURCE_URL;
}

/** Where the licence text is read, beside the source. */
export function licenseUrl(source: string): string {
  return source.startsWith("https://github.com/") ? `${source}/blob/main/LICENSE` : source;
}
