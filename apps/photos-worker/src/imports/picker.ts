import type { ImportSourceManifest } from "@saas/contracts/photos-imports";
import { typeOf } from "@saas/media";
import { AiCustodyError, mintGoogleSignIn } from "../ai/custody.js";
import { bring, takeSome, type Detail, type Did, type Remote } from "./bring.js";
import { settle } from "./items.js";
import { SourceError, type ItemRow, type Job, type Outcome, type Source } from "./job.js";
import { PickerClient, type PickedItem } from "./picker-client.js";

// Photos chosen in Google Photos (import design §4; PXM-5). The person signs in,
// chooses in Google's own window, and the import waits for that. The address of
// a file lives an hour and is not kept: it is asked for again in every step.

export const PICKER: ImportSourceManifest = {
  kind: "picker",
  displayName: "Choose from Google Photos",
  fields: [],
  options: [],
  permissions: { required: [], optional: [] },
  notes: "Sign in to Google and choose up to 2,000 photos and videos at a time. PixelRoll sees only what you choose. Google leaves out where a photo was taken and converts videos, and albums do not come along: for everything as it was, import a Google Takeout. PixelRoll forgets the sign-in when the import ends; Google goes on listing PixelRoll among your connected apps until you remove it there.",
};

export interface PickerSource {
  session: string;
  pickerUrl: string;
  account: string | null;
  /** After this nobody waits for the choice any more. */
  until: number;
}

const PICKED = "google-photos";
const LEAST_MS = 5_000;
const CALLS = 6;
const sourceOf = (j: Job): PickerSource => JSON.parse(j.row.source) as PickerSource;

export const picker: Source = async (j) => {
  const { o, row } = j;
  if (!row.credential_ref) return "selection_expired";
  try {
    const signIn = await mintGoogleSignIn(o.env.INTEGRATIONS_WORKER, o.ctx.orgId, row.credential_ref, o.requestId);
    if (!signIn) return "selection_expired";
    const c = new PickerClient(signIn.accessToken);
    return { find: () => find(j, c), take: () => take(j, c) };
  } catch (err) {
    if (!(err instanceof AiCustodyError)) throw err;
    // The person took the permission back.
    return err.code === "connection_tripped" ? "source_refused" : "unknown";
  }
};

interface Look {
  other?: number;
  picked?: boolean;
  page?: string | null;
  n?: number;
}

/** A session that is not there any more. */
const ended = (err: unknown): Outcome => {
  if (err instanceof SourceError && err.code === "not_found") return { next: "stop", problem: "selection_expired" };
  throw err;
};

async function find(j: Job, c: PickerClient): Promise<Outcome> {
  const at = j.cursor as Look;
  const { session, until } = sourceOf(j);
  try {
    if (!at.picked) {
      const s = await c.session(session);
      if (!s.mediaItemsSet) return Date.now() > until ? { next: "stop", problem: "selection_expired" } : { next: "wait", ms: Math.max(LEAST_MS, s.everyMs), progress: true };
      at.picked = true;
    }
    for (let call = 0; call < CALLS; call++) {
      const { items, next } = await c.items(session, at.page ?? null);
      const rows = items.map((i, k) => row(j, i, (at.n ?? 0) + k));
      if (rows.length) await j.o.s.atomically([j.o.s.insertManyStatement("photos_import_item", rows, { skip: true })]);
      at.n = (at.n ?? 0) + items.length;
      at.page = next;
      if (!next) return { next: "done" };
    }
    return { next: "more" };
  } catch (err) {
    return ended(err);
  }
}

/** In the order they are listed, so that what is taken together is listed together. */
const refOf = (n: number, id: string) => `${String(n).padStart(5, "0")}-${id}`;
const idOf = (ref: string) => ref.slice(6);

function row(j: Job, i: PickedItem, n: number): Record<string, string | number | null> {
  const name = (i.mediaFile?.filename ?? "").slice(0, 1000) || "photo";
  // A video comes converted, whatever it was called.
  const mime = i.type === "VIDEO" ? "video/mp4" : (i.mediaFile?.mimeType ?? "");
  const takenAt = Date.parse(i.createTime ?? "");
  const reason = typeOf(mime, name) ? null : "unsupported_type";
  const d: Detail = { ...(mime ? { mime } : {}), ...(Number.isFinite(takenAt) ? { takenAt } : {}), device: { id: PICKED, asset: i.id.slice(0, 256) } };
  return { import_id: j.row.id, ref: refOf(n, i.id), name, size_bytes: 0, state: reason ? "skipped" : "pending", reason, detail: reason ? null : JSON.stringify(d), updated_at: Date.now() };
}

async function take(j: Job, c: PickerClient): Promise<Outcome> {
  const { s } = j.o;
  const { session } = sourceOf(j);
  // Addresses for whatever is asked for: as many pages as it takes, each once.
  const seen = new Map<string, PickedItem>();
  let page: string | null | undefined;
  let reading = Promise.resolve();
  const fresh = async (id: string): Promise<PickedItem> => {
    reading = reading.then(async () => {
      while (!seen.has(id) && page !== null) {
        const r = await c.items(session, page ?? null);
        for (const i of r.items) seen.set(i.id, i);
        page = r.next;
      }
    });
    await reading;
    const item = seen.get(id);
    if (!item) throw new SourceError("not_found");
    return item;
  };
  const one = async (item: ItemRow): Promise<Did> => {
    // The bytes may differ from one time to the next; the id does not.
    const [there] = await s.select<{ id: string; trashed_at: number | null }>("photos_asset", { library_id: j.row.library_id, owner_id: j.row.user_id, device_id: PICKED, device_asset_id: idOf(item.ref).slice(0, 256) }, { columns: ["id", "trashed_at"], limit: 1 });
    if (there && !item.upload_id) {
      await (there.trashed_at === null ? settle(j, item, "duplicate", "in_library", there.id) : settle(j, item, "skipped", "in_trash", there.id));
      return "done";
    }
    const picked = await fresh(idOf(item.ref));
    // Google is still converting it, or could not.
    const status = picked.mediaFile?.mediaFileMetadata?.videoMetadata?.processingStatus;
    if (picked.type === "VIDEO" && status && status !== "READY") return { later: "source_unavailable" };
    const remote: Remote = { open: (offset, length) => c.file(picked, offset, length) };
    return bring(j, item, remote);
  };
  try {
    // Gone altogether is another matter than one photo that is gone.
    await c.session(session);
  } catch (err) {
    return ended(err);
  }
  return takeSome(j, one, async () => null);
}

/** Tells Google that the selection is not needed any more. */
export async function endSelection(j: Pick<Job, "o" | "row">): Promise<void> {
  if (!j.row.credential_ref) return;
  try {
    const signIn = await mintGoogleSignIn(j.o.env.INTEGRATIONS_WORKER, j.o.ctx.orgId, j.row.credential_ref, j.o.requestId);
    if (signIn) await new PickerClient(signIn.accessToken).end((JSON.parse(j.row.source) as PickerSource).session);
  } catch (err) {
    if (!(err instanceof AiCustodyError || err instanceof SourceError)) throw err;
  }
}
