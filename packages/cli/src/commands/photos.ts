// Photos and albums (PXA-13). Thin adapters over the SDK's photo clients.
//
// `photos changes` follows the change feed as a device of its own: the server
// remembers how far this device has read, and it is told only after every
// change has been printed. Stopped half way, it prints the rest again.

import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import * as path from "node:path";

import type { PixelRoll } from "@saas/sdk";
import { uploadFile, type UploadedFile } from "@saas/upload-client";

import type { CommandContext, CommandResult } from "../router.js";
import { CLI_BIN } from "../brand.js";
import { formatOutput } from "../output/index.js";
import { UsageError } from "../errors.js";
import { resolveOrgId } from "./helpers.js";

const OK: CommandResult = { exitCode: 0 };

function flag(ctx: CommandContext, name: string): string | undefined {
  const v = ctx.flags[name];
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

/** `--name` or `--name=true|false`; undefined when it is not given. */
function yesNo(ctx: CommandContext, name: string): boolean | undefined {
  const v = ctx.flags[name];
  if (v === undefined) return undefined;
  if (v === true || v === "true") return true;
  if (v === "false") return false;
  throw new UsageError(`--${name} must be true or false (got ${v})`);
}

function some(ctx: CommandContext, usage: string, from = 0): string[] {
  const ids = ctx.args.slice(from);
  if (ids.length === 0) throw new UsageError(`usage: ${CLI_BIN} ${usage}`);
  return ids;
}

function table(ctx: CommandContext, data: unknown, title: string, rows: Record<string, string>[]): void {
  ctx.stdout(ctx.outputMode === "json" ? formatOutput({ mode: "json", data }) : formatOutput({ mode: "human", rows, title, columns: Object.keys(rows[0] ?? { id: "" }) }));
}

function record(ctx: CommandContext, data: unknown, title: string, fields: Record<string, string>): void {
  ctx.stdout(ctx.outputMode === "json" ? formatOutput({ mode: "json", data }) : formatOutput({ mode: "human", record: fields, title }));
}

/** What was changed and what was not theirs to change. Exit code 1 when something was refused. */
function outcome(ctx: CommandContext, data: { changed: string[]; refused: string[] }, title: string): CommandResult {
  record(ctx, data, title, { changed: String(data.changed.length), refused: data.refused.length ? data.refused.join(" ") : "0" });
  return data.refused.length ? { exitCode: 1 } : OK;
}

/** Larger files are sent in parts. The API takes 95 MB in one request; well below it, a part that fails costs less to send again. */
const ONE_REQUEST = 50 * 1024 * 1024;

/** A large file, straight to the storage where that takes it. Stopped half way, the same command goes on with it. */
async function uploadLarge(ctx: CommandContext, sdk: PixelRoll, to: { orgId: string; libraryId: string }, file: string, about: { filename: string; takenAt: string; size: number }): Promise<UploadedFile> {
  const handle = await fs.open(file);
  let shown = -1;
  try {
    return await uploadFile(
      sdk.photoUploads,
      {
        name: about.filename,
        type: "",
        size: about.size,
        takenAt: about.takenAt,
        async slice(from, end) {
          const bytes = new Uint8Array(end - from);
          for (let at = 0; at < bytes.byteLength; ) {
            const { bytesRead } = await handle.read(bytes, at, bytes.byteLength - at, from + at);
            if (bytesRead === 0) throw new Error(`${file} got shorter while it was being sent`);
            at += bytesRead;
          }
          return bytes;
        },
      },
      {
        ...to,
        hasher: () => {
          const h = createHash("sha1");
          return { update: (b) => void h.update(b), digest: () => h.digest("hex") };
        },
        onProgress: ({ phase, bytes, total }) => {
          const tenth = Math.floor((bytes / total) * 10);
          if (ctx.outputMode === "json" || (tenth === shown && phase !== "checking")) return;
          shown = tenth;
          ctx.stderr(phase === "checking" ? `${about.filename}: checking the copy` : `${about.filename}: ${phase} ${tenth * 10}%`);
        },
      },
    );
  } finally {
    await handle.close();
  }
}

export async function photosUploadCommand(ctx: CommandContext): Promise<CommandResult> {
  const files = some(ctx, "photos upload <file> [<file>…] [--library=ID] [--album=ID]");
  const orgId = await resolveOrgId(ctx, false);
  const sdk = await ctx.sdk();
  const libraryId = flag(ctx, "library") ?? (await sdk.photos.current(orgId)).libraries[0]!.id;
  const done = [];
  for (const file of files) {
    const { size, mtime } = await fs.stat(file);
    const [filename, takenAt] = [path.basename(file), mtime.toISOString()];
    const { asset, duplicate } = size > ONE_REQUEST ? await uploadLarge(ctx, sdk, { orgId, libraryId }, file, { filename, takenAt, size }) : await sdk.photos.upload(orgId, libraryId, new Blob([await fs.readFile(file)]), { filename, takenAt });
    done.push({ file, id: asset.id, duplicate, trashed: asset.trashedAt !== null });
  }
  const albumId = flag(ctx, "album");
  if (albumId !== undefined) await sdk.albums.addAssets(orgId, albumId, done.map((d) => d.id));
  table(ctx, done, "Uploaded", done.map((d) => ({ id: d.id, file: d.file, note: d.trashed ? "in the trash: photos restore brings it back" : d.duplicate ? "already there" : "" })));
  return OK;
}

export async function photosSearchCommand(ctx: CommandContext): Promise<CommandResult> {
  const orgId = await resolveOrgId(ctx, false);
  const sdk = await ctx.sdk();
  const [tag, visibility, cursor, limit] = [flag(ctx, "tag"), flag(ctx, "visibility"), flag(ctx, "cursor"), flag(ctx, "limit")];
  const trashed = yesNo(ctx, "trashed");
  const page = await sdk.photoLibrary.search(orgId, {
    limit: limit === undefined ? 50 : Number(limit),
    ...(ctx.args.length ? { query: ctx.args.join(" ") } : {}),
    ...(tag === undefined ? {} : { tag }),
    ...(visibility === undefined ? {} : { visibility: visibility as "timeline" | "archive" | "locked" }),
    ...(trashed === undefined ? {} : { trashed }),
    ...(cursor === undefined ? {} : { cursor }),
  });
  const next = page.meta.cursor ?? null;
  table(ctx, { photos: page.data, next_cursor: next }, next ? `Photos (more: --cursor=${next})` : "Photos", page.data.map((a) => ({ id: a.id, taken: a.takenAt, kind: a.kind, name: a.originalName ?? "", copies: `${a.copies.verified} of ${a.copies.wanted}` })));
  return OK;
}

export async function photosSetCommand(ctx: CommandContext): Promise<CommandResult> {
  const usage = "photos set <id> [<id>…] [--favourite=true|false] [--visibility=timeline|archive|locked] [--title=TEXT] [--description=TEXT]";
  const ids = some(ctx, usage);
  const [favourite, visibility, title, description] = [yesNo(ctx, "favourite"), flag(ctx, "visibility"), flag(ctx, "title"), flag(ctx, "description")];
  if (favourite === undefined && visibility === undefined && title === undefined && description === undefined) throw new UsageError(`usage: ${CLI_BIN} ${usage}`);
  const orgId = await resolveOrgId(ctx, false);
  const { assets, refused } = await (await ctx.sdk()).photoLibrary.update(orgId, ids, {
    ...(favourite === undefined ? {} : { favourite }),
    ...(visibility === undefined ? {} : { visibility: visibility as "timeline" | "archive" | "locked" }),
    ...(title === undefined ? {} : { title }),
    ...(description === undefined ? {} : { description }),
  });
  return outcome(ctx, { changed: assets.map((a) => a.id), refused }, "Changed");
}

export async function photosTrashCommand(ctx: CommandContext): Promise<CommandResult> {
  const ids = some(ctx, "photos trash <id> [<id>…]");
  const orgId = await resolveOrgId(ctx, false);
  return outcome(ctx, await (await ctx.sdk()).photoLibrary.trash(orgId, ids), "In the trash for 30 days");
}

export async function photosRestoreCommand(ctx: CommandContext): Promise<CommandResult> {
  const ids = some(ctx, "photos restore <id> [<id>…]");
  const orgId = await resolveOrgId(ctx, false);
  return outcome(ctx, await (await ctx.sdk()).photoLibrary.restore(orgId, ids), "Restored");
}

export async function photosChangesCommand(ctx: CommandContext): Promise<CommandResult> {
  const device = flag(ctx, "device") ?? "cli";
  const orgId = await resolveOrgId(ctx, false);
  const { photoLibrary } = await ctx.sdk();
  let cursor = flag(ctx, "since");
  // Looking back from a cursor does not move the device's own place.
  const follow = cursor === undefined;
  for (let more = true; more; ) {
    const page = await photoLibrary.changes(orgId, cursor === undefined ? { device } : { since: cursor });
    if (page.reset && ctx.outputMode === "human") ctx.stdout(`Device "${device}" is new here. It has the changes from now on; run this again to see them.`);
    for (const c of page.changes) {
      const what = c.kind === "album_asset" ? `${c.albumId} ${c.assetId}` : c.kind === "partner" ? `${c.sharerId} → ${c.sharedWithId}` : c.kind === "memory" ? c.day : c.kind === "album_member" ? `${c.albumId} ${c.userId}` : c.id;
      ctx.stdout(ctx.outputMode === "json" ? JSON.stringify(c) : `${c.at}  ${c.op}  ${c.kind}  ${what}`);
    }
    cursor = page.cursor;
    if (follow) await photoLibrary.ackChanges(orgId, device, cursor);
    more = page.more;
  }
  return OK;
}

export async function albumsListCommand(ctx: CommandContext): Promise<CommandResult> {
  const orgId = await resolveOrgId(ctx, false);
  const albums = await (await ctx.sdk()).albums.list(orgId);
  table(ctx, albums, "Albums", albums.map((a) => ({ id: a.id, name: a.name, role: a.role, photos: String(a.assetCount), shared: a.shared ? "yes" : "no" })));
  return OK;
}

export async function albumsCreateCommand(ctx: CommandContext): Promise<CommandResult> {
  const [name, ...assetIds] = some(ctx, "albums create <name> [<photo-id>…]") as [string, ...string[]];
  const orgId = await resolveOrgId(ctx, false);
  const album = await (await ctx.sdk()).albums.create(orgId, { name, assetIds });
  record(ctx, album, "Album created", { id: album.id, name: album.name, photos: String(album.assetCount) });
  return OK;
}

export async function albumsAddCommand(ctx: CommandContext): Promise<CommandResult> {
  const usage = "albums add <album-id> <photo-id> [<photo-id>…]";
  const ids = some(ctx, usage, 1);
  const orgId = await resolveOrgId(ctx, false);
  const { added, refused } = await (await ctx.sdk()).albums.addAssets(orgId, ctx.args[0]!, ids);
  return outcome(ctx, { changed: added, refused }, "Added");
}

export async function albumsRemoveCommand(ctx: CommandContext): Promise<CommandResult> {
  const usage = "albums remove <album-id> <photo-id> [<photo-id>…]";
  const ids = some(ctx, usage, 1);
  const orgId = await resolveOrgId(ctx, false);
  const { removed } = await (await ctx.sdk()).albums.removeAssets(orgId, ctx.args[0]!, ids);
  return outcome(ctx, { changed: removed, refused: [] }, "Removed from the album");
}
