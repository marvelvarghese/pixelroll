import type { ImmichCheck, ImportSourceManifest } from "@saas/contracts/photos-imports";
import { ImmichClient, OLDEST_MAJOR, OPTIONAL, REQUIRED } from "./immich-client.js";
import { SourceError } from "./job.js";

// What an Immich server is as a source: what the console asks for, and how a
// server and a key are tried before anything is imported (import design §4;
// PXM-2).

export const IMMICH: ImportSourceManifest = {
  kind: "immich",
  displayName: "Immich server",
  fields: [
    { key: "url", label: "Server address", secret: false, required: true, placeholder: "https://photos.example.com" },
    { key: "apiKey", label: "API key", secret: true, required: true },
  ],
  options: [{ key: "sharedAlbums", label: "Albums others share with me", notes: "Also copies those albums, with other people's photos in them, as photos of yours." }],
  permissions: { required: REQUIRED, optional: OPTIONAL },
  notes: "Make a key in Immich under Account settings, API keys. PixelRoll only reads: nothing on the server is changed. Photos in its locked folder and its trash stay behind, because Immich shows locked photos to no key. The server must be reachable from the internet over https. PixelRoll erases the key when the import ends; delete it in Immich then too.",
};

export type Checked = { ok: true; user: string; check: ImmichCheck } | { ok: false; code: "source_unavailable" | "source_refused" | "source_unsupported" | "source_permissions"; missing?: string[]; version?: string };

/** Asks a server who the key is for, and whether an import can work. */
export async function checkImmich(url: string, apiKey: string): Promise<Checked> {
  const c = new ImmichClient(url, apiKey);
  try {
    const version = await c.version();
    if (version.major < OLDEST_MAJOR) return { ok: false, code: "source_unsupported", version: version.text };
    const may = await c.permissions();
    const lacks = (all: string[]) => (may === null || may.includes("all") ? [] : all.filter((p) => !may.includes(p)));
    const required = lacks(REQUIRED);
    if (required.length) return { ok: false, code: "source_permissions", missing: required };
    const missing = lacks(OPTIONAL);
    const [me, albums, counts] = await Promise.all([c.me(), c.albums(), missing.includes("asset.statistics") ? null : c.counts()]);
    return { ok: true, user: me.id, check: { version: version.text, user: me.name, photos: counts?.images ?? null, videos: counts?.videos ?? null, albums: albums.length, missing } };
  } catch (err) {
    if (!(err instanceof SourceError)) throw err;
    return { ok: false, code: err.code === "unavailable" ? "source_unavailable" : err.code === "refused" ? "source_refused" : "source_unsupported" };
  }
}
