import type { Face, PeopleChanges, Person } from "@saas/contracts/photos-ai";
import type { PhotoAlbum, PhotoChange, PhotoChanges, PhotoMemory, PhotoPartners } from "@saas/contracts/photos";
import { toImmichId } from "@saas/contracts/immich-ids";
import { controlScope } from "@saas/photos-db";
import { iso, syncAsset, syncExif, viewAssets, type FeedAsset } from "./assets.js";
import { sha256Hex, userUuid, type AppUser } from "./auth.js";
import { preferencesOf, sessionOf, signedIn } from "./groups.js";
import { bodyOf, ImmichError } from "./http.js";
import { memoryId } from "./memories.js";
import { nativeJson, nativeFetch, NativeError, rolesOn, sending } from "./native.js";
import { faceLine, personLine } from "./people.js";
import { knownPeople, syncUser } from "./users.js";
import { on, type ServerRequest } from "./surface.js";

// Sync (PXK-9). The app keeps a copy of everything it shows, and asks for what
// is new: `POST /sync/stream` answers JSON lines `{type, data, ack}`, and the
// app sends the `ack` of the last line of each run of one type once it has kept
// them. Lines are taken in order, so the ack of one says all before it are in.
//
// Where a device is, is therefore one place in the native change feed ("At"),
// not one for each type. Lines of data have an ack that says nothing; at the
// end of each piece comes a `SyncAckV1`, which is only there to be acknowledged
// and carries the new place, or several, one to a line. What a stream has not sent this device before is
// read whole first ("Snap", which can be taken up again half way), and then
// followed from where the feed was when that began. Sending a thing twice does
// no harm: each line is its state now.
//
// What a phone does with a deletion matters: told `AssetDeleteV1`, an Android
// app that manages its owner's gallery puts the phone's own copy in the trash.
// It is only sent for a photo of theirs that was deleted for good. One that is
// only not to be seen any more is a `PartnerAssetDeleteV1`, which forgets it.

/** Streams with their own place, and what each is made of. */
const OWN = ["AssetsV2", "AssetExifsV1", "StacksV1"];
const OTHERS = ["PartnerAssetsV2", "PartnerAssetExifsV1"];
const ALBUMS = ["AlbumsV2", "AlbumsV3", "AlbumUsersV1", "AlbumAssetsV2", "AlbumAssetExifsV1", "AlbumToAssetsV1"];
const FOLLOWED = [...OWN, ...OTHERS, ...ALBUMS];
/** Small things, sent whole when they are not what the device has. */
/** What models found, each with a feed of its own in every library. */
const FOUND = ["PeopleV1", "AssetFacesV3"] as const;
const STATES = ["AuthUsersV1", "AuthUsersV2", "UsersV1", "UserMetadataV1", "PartnersV1", "MemoriesV1", "MemoriesV2", "MemoryToAssetsV1", "MemoryToAssetsV2"];
export const SYNCED = [...FOLLOWED, ...FOUND, ...STATES];
/** A stream by what it sends, for a device that throws away its place in one. */
const STREAM_OF: Record<string, string> = {
  AssetV2: "AssetsV2", AssetDeleteV1: "AssetsV2", AssetExifV1: "AssetExifsV1", StackV1: "StacksV1", StackDeleteV1: "StacksV1", PartnerAssetV2: "PartnerAssetsV2", PartnerAssetDeleteV1: "PartnerAssetsV2", PartnerAssetExifV1: "PartnerAssetExifsV1",
  AlbumV2: "AlbumsV2", AlbumV3: "AlbumsV3", AlbumDeleteV1: "AlbumsV3", AlbumUserV1: "AlbumUsersV1", AlbumUserDeleteV1: "AlbumUsersV1", AlbumAssetCreateV2: "AlbumAssetsV2", AlbumAssetUpdateV2: "AlbumAssetsV2", AlbumAssetExifCreateV1: "AlbumAssetExifsV1", AlbumAssetExifUpdateV1: "AlbumAssetExifsV1",
  AlbumToAssetV1: "AlbumToAssetsV1", AlbumToAssetDeleteV1: "AlbumToAssetsV1", AuthUserV1: "AuthUsersV1", AuthUserV2: "AuthUsersV2", UserV1: "UsersV1", UserMetadataV1: "UserMetadataV1", PartnerV1: "PartnersV1", PartnerDeleteV1: "PartnersV1",
  MemoryV1: "MemoriesV1", MemoryV2: "MemoriesV2", MemoryDeleteV1: "MemoriesV2", MemoryToAssetV1: "MemoryToAssetsV1", MemoryToAssetV2: "MemoryToAssetsV2", MemoryToAssetDeleteV1: "MemoryToAssetsV2",
  PersonV1: "PeopleV1", PersonDeleteV1: "PeopleV1", AssetFaceV3: "AssetFacesV3", AssetFaceDeleteV1: "AssetFacesV3",
};

/** Photos in one piece: the app writes a run of one type at once. */
const PIECE = 2000;
const PAGE = 500;
/** A Worker may ask other Workers a thousand things in one request; a very large library takes more than one sync. */
const CALLS = 800;

interface Place {
  seq: number;
  key: string;
}
const ACK_RE = /^([A-Za-z][A-Za-z0-9.]{0,59})\|(\d{1,15})\|([^|\n]{0,20000})$/;
const NOTHING = "Line|0|";
const DONE = "done";

const line = (type: string, data: unknown, ack = NOTHING) => `${JSON.stringify({ type, data, ack })}\n`;
/** A place, for `together` to put in a line: never on its own, because the app acknowledges only the last of a run of lines. */
const MARK = "\0";
const mark = (name: string, seq: number, key = "") => `${MARK}${name}|${seq}|${key}`;
async function* together(lines: AsyncGenerator<string>): AsyncGenerator<string> {
  let marks: string[] = [];
  const told = () => line("SyncAckV1", {}, marks.join("\n"));
  for await (const l of lines) {
    if (l.startsWith(MARK)) {
      marks.push(l.slice(1));
      continue;
    }
    if (marks.length) yield told();
    marks = [];
    yield l;
  }
  if (marks.length) yield told();
}
const short = async (v: unknown) => (await sha256Hex(JSON.stringify(v))).slice(0, 12);

const whose = (r: ServerRequest, u: AppUser) => ({ session_id: sessionOf(u), server_id: r.server.id });

async function places(r: ServerRequest, u: AppUser): Promise<Map<string, Place>> {
  const rows = await controlScope(r.env, r.ctx).select<{ type: string; ack: string }>("immich_sync_ack", whose(r, u), { columns: ["type", "ack"] });
  return new Map(rows.flatMap((x) => {
    const m = ACK_RE.exec(x.ack);
    return m ? [[x.type, { seq: Number(m[2]), key: m[3]! }]] : [];
  }));
}

/** The device starts again from nothing. */
async function forget(r: ServerRequest, u: AppUser): Promise<void> {
  const c = controlScope(r.env, r.ctx);
  await c.atomically([c.deleteStatement("immich_sync_ack", whose(r, u)), c.updateStatement("immich_session_device", { session_id: sessionOf(u) }, { resync: 0 })]);
}

// ── one sync ────────────────────────────────────────────────────────────────

class Sync {
  private calls = 0;
  /** A little before now: clocks differ. */
  private readonly started = Date.now() - 60_000;
  private sharers!: Set<string>;
  private roles!: Map<string, string>;
  /** Libraries nobody else adds to: a photo deleted from one was this person's. */
  private alone!: Set<string>;
  private sent = new Set<string>();
  private partners: { by: string; with: string; inTimeline: boolean }[] = [];

  constructor(
    private readonly r: ServerRequest,
    private readonly u: AppUser,
    private readonly types: Set<string>,
    private readonly has: Map<string, Place>,
    /** The end of the feed when this began. */
    private readonly top: number,
  ) {}

  private wants = (...t: string[]) => t.some((x) => this.types.has(x));
  private full = () => this.calls >= CALLS;
  private ask<T>(path: string, init?: RequestInit): Promise<T> {
    this.calls++;
    return nativeJson<T>(this.r, this.u, path, init);
  }
  private async view(ids: string[]): Promise<Map<string, FeedAsset>> {
    this.calls += Math.ceil(ids.length / 500);
    return viewAssets(this.r, this.u, ids);
  }

  /** Every line of the answer, in the order the app has to take them. */
  async *lines(): AsyncGenerator<string> {
    await this.meet();
    yield* this.people();
    const at = this.has.get("At");
    const known = new Set(at?.key.split(",") ?? []);
    const place = new Map<string, number>(FOLLOWED.filter((t) => this.types.has(t) && known.has(t)).map((t) => [t, at!.seq]));
    for (const [name, group] of [["own", OWN], ["others", OTHERS], ["albums", ALBUMS]] as const) {
      const missing = group.filter((t) => this.types.has(t) && !place.has(t));
      if (missing.length === 0) continue;
      // An album's photos have to be on the phone before it: also those that came since the photos were sent.
      if (name === "albums" && place.size && !(yield* this.follow(place))) return;
      const began = yield* this.snapshot(name, missing);
      if (began === null) return;
      for (const t of missing) place.set(t, began);
    }
    if (place.size && !(yield* this.follow(place))) return;
    yield* this.memories();
    if (!(yield* this.findings())) return;
    yield line("SyncCompleteV1", {}, place.size ? `At|${Math.min(...place.values())}|${[...place.keys()].join(",")}` : NOTHING);
  }

  /** People, then faces, a library at a time; the app keeps a face whether or not it has its photo. False if it has to go on another time. */
  private async *findings(): AsyncGenerator<string, boolean> {
    for (const stream of FOUND) {
      if (!this.types.has(stream)) continue;
      for (const lib of this.roles.keys()) {
        const name = `Feed.${stream}.${lib.slice(4)}`;
        for (let from = this.has.get(name)?.seq ?? 0, more = true; more; ) {
          if (this.full()) return false;
          const p = await this.ask<PeopleChanges>(`/photos/libraries/${lib}/people:changes?entity=${stream === "PeopleV1" ? "person" : "face"}&after=${from}&limit=1000`);
          for (const c of p.changes) {
            const now = p.now[c.id];
            if (stream === "PeopleV1") yield now ? line("PersonV1", personLine(now as Person, this.u)) : line("PersonDeleteV1", { personId: toImmichId(c.id) });
            else yield now ? line("AssetFaceV3", faceLine(now as Face)) : line("AssetFaceDeleteV1", { assetFaceId: toImmichId(c.id) });
          }
          [from, more] = [p.cursor, p.more];
          if (p.changes.length) yield mark(name, from);
        }
      }
    }
    return true;
  }

  private moved = false;
  /** Reads the feed to its end, for each stream from where it is; false if it has to go on another time. */
  private async *follow(place: Map<string, number>): AsyncGenerator<string, boolean> {
    for (let from = Math.min(...place.values()); ; ) {
      if (this.full()) return false;
      const page = await this.ask<PhotoChanges>(`/photos/changes?since=${from}&limit=${PAGE}&detail=true`);
      from = Number(page.cursor);
      this.moved ||= page.changes.length > 0;
      yield* this.page(page.changes, new Set([...place].filter(([, p]) => p < from).map(([t]) => t)));
      for (const [t, p] of place) place.set(t, Math.max(p, from));
      if (page.changes.length) yield mark("At", from, [...place.keys()].join(","));
      if (!page.more) return true;
    }
  }

  /** Whose photos this person sees, besides their own. */
  private async meet(): Promise<void> {
    const { r, u } = this;
    this.calls += 4;
    const [roles, p, added] = await Promise.all([
      rolesOn(r, u), this.ask<PhotoPartners>("/photos/partners"),
      this.ask<{ value: string }[]>("/photos/search:values", sending("POST", { field: "owner", whose: "others", visibility: "unlocked", trashed: "any" })),
    ]);
    this.roles = roles;
    this.sharers = new Set(p.sharedBy.map((x) => x.userId));
    this.partners = [...p.sharedWith.map((x) => ({ by: u.userId, with: x.userId, inTimeline: false })), ...p.sharedBy.map((x) => ({ by: x.userId, with: u.userId, inTimeline: x.inTimeline }))];
    this.alone = new Set();
    // The app shows only one's own photos and partners', and from v4.1 on throws the rest away: whoever adds
    // to a library they share is a partner there, and so is whoever has left it and whose photos stayed.
    const others = new Set(added.map((x) => x.value));
    for (const [lib, role] of roles) {
      const adding = (await this.ask<{ userId: string; role: string }[]>(`/photos/libraries/${lib}/members`)).filter((m) => m.userId !== u.userId && m.role !== "viewer");
      if (adding.length === 0 && role === "owner") this.alone.add(lib);
      for (const m of adding) others.add(m.userId);
    }
    this.partners = [...this.partners.filter((x) => x.with !== u.userId || !others.has(x.by)), ...[...others].sort().map((by) => ({ by, with: u.userId, inTimeline: true }))];
  }

  // ── small things, whole ───────────────────────────────────────────────────

  private async *state(stream: string, now: unknown, lines: () => string[]): AsyncGenerator<string> {
    if (!this.wants(stream)) return;
    const key = await short(now);
    if (this.has.get(`State.${stream}`)?.key === key) return;
    yield* lines();
    yield mark(`State.${stream}`, 0, key);
  }

  private async *people(): AsyncGenerator<string> {
    const { r, u } = this;
    const known = await knownPeople(r);
    const me = { ...syncUser(u.userId, known.get(u.userId) ?? { user_id: u.userId, email: u.email, name: u.name }), isAdmin: u.isAdmin, pinCode: null, storageLabel: null, quotaSizeInBytes: null, quotaUsageInBytes: 0 };
    yield* this.state("AuthUsersV1", me, () => [line("AuthUserV1", { ...me, oauthId: "" })]);
    yield* this.state("AuthUsersV2", me, () => [line("AuthUserV2", { ...me, oauthId: null })]);
    const all = [...new Set([u.userId, ...known.keys(), ...this.partners.flatMap((p) => [p.by, p.with])])].sort().map((id) => syncUser(id, known.get(id)));
    all.forEach((w) => this.sent.add(w.id));
    yield* this.state("UsersV1", all, () => all.map((w) => line("UserV1", w)));
    const preferences = await preferencesOf(this.r, u);
    yield* this.state("UserMetadataV1", preferences, () => [line("UserMetadataV1", { userId: userUuid(u.userId), key: "preferences", value: preferences })]);
    if (!this.wants("PartnersV1")) return;
    // What the device has is in its place, so that it can be told who is a partner no longer.
    const pair = (p: (typeof this.partners)[number]) => `${userUuid(p.by)}/${userUuid(p.with)}`;
    const now = this.partners.map((p) => `${pair(p)}/${p.inTimeline ? 1 : 0}`).sort();
    const had = (this.has.get("State.PartnersV1")?.key ?? "").split(",").filter(Boolean);
    if (now.join() === had.join() && this.has.has("State.PartnersV1")) return;
    const pairs = new Set(this.partners.map(pair));
    for (const h of had) {
      const [sharedById, sharedWithId] = h.split("/");
      if (!pairs.has(`${sharedById}/${sharedWithId}`)) yield line("PartnerDeleteV1", { sharedById, sharedWithId });
    }
    for (const p of this.partners) yield line("PartnerV1", { sharedById: userUuid(p.by), sharedWithId: userUuid(p.with), inTimeline: p.inTimeline });
    yield mark("State.PartnersV1", 0, now.join());
  }

  /** The memories of yesterday to three days on, so that a phone that is offline has the next ones. */
  private async *memories(): AsyncGenerator<string> {
    const streams = ["MemoriesV1", "MemoriesV2", "MemoryToAssetsV1", "MemoryToAssetsV2"].filter((t) => this.types.has(t));
    const today = iso(Date.now()).slice(0, 10);
    const had = new Map(streams.map((t) => [t, this.has.get(`State.${t}`)?.key.split(";") ?? ["", ""]]));
    if (streams.length === 0 || (!this.moved && [...had.values()].every(([day]) => day === today))) return;
    const dates = [-1, 0, 1, 2, 3].map((d) => iso(Date.now() + d * 86_400_000).slice(0, 10));
    const all: { on: string; hash: string; m: PhotoMemory }[] = [];
    for (const on of dates) for (const m of await this.ask<PhotoMemory[]>(`/photos/memories?date=${on}`)) if (m.assets.length) all.push({ on, m, hash: await short([on, m.saved, m.seen, m.assets.map((a) => a.id)]) });
    const now = all.map((x) => `${x.m.day}:${x.hash}`);
    for (const t of streams) {
      const was = (had.get(t)![1] ?? "").split(",").filter(Boolean);
      const changed = all.filter((x) => !was.includes(`${x.m.day}:${x.hash}`));
      if (t.startsWith("MemoriesV")) {
        // One that changed is taken away first, and with it the photos it had.
        for (const w of was) if (!now.includes(w)) yield line("MemoryDeleteV1", { memoryId: memoryId(w.slice(0, 10)) });
        for (const { on, m } of changed) {
          const at = `${m.day}T00:00:00.000Z`;
          yield line(t === "MemoriesV1" ? "MemoryV1" : "MemoryV2", {
            id: memoryId(m.day), createdAt: at, updatedAt: at, deletedAt: null, ownerId: userUuid(this.u.userId), type: "on_this_day", data: { year: Number(m.day.slice(0, 4)) }, isSaved: m.saved, memoryAt: at,
            seenAt: m.seen ? `${on}T00:00:00.000Z` : null, showAt: `${on}T00:00:00.000Z`, hideAt: `${on}T23:59:59.999Z`,
          });
        }
      } else for (const { m } of changed) for (const a of m.assets) yield line(t === "MemoryToAssetsV1" ? "MemoryToAssetV1" : "MemoryToAssetV2", { memoryId: memoryId(m.day), assetId: toImmichId(a.id) });
      yield mark(`State.${t}`, 0, `${today};${now.join()}`);
    }
  }

  // ── photos ────────────────────────────────────────────────────────────────

  /** A partner shows their timeline: what they archived is seen, if at all, in an album. */
  private kind = (a: FeedAsset): "own" | "others" | "album" =>
    a.ownerId === this.u.userId ? "own" : this.roles.has(a.libraryId) || (this.sharers.has(a.ownerId) && a.visibility === "timeline" && a.trashedAt === null) ? "others" : "album";

  /** Photos, each as the kind of thing it is to this person, and then what is known of each. */
  private *photos(all: Iterable<FeedAsset>, streams: Set<string>): Generator<string> {
    const each = [...all].map((a) => ({ a, kind: this.kind(a) }));
    // A stack is told of with one's own photos only: a photo whose stack the app does not have would not be shown.
    const bare = (a: FeedAsset) => ({ ...syncAsset(a), stackId: null });
    if (streams.has("AssetsV2")) for (const { a, kind } of each) if (kind === "own") yield line("AssetV2", streams.has("StacksV1") || this.types.has("StacksV1") ? syncAsset(a) : bare(a));
    if (streams.has("StacksV1")) {
      const stacks = new Map(each.flatMap(({ a, kind }) => (kind === "own" && a.stack ? [[a.stack.id, a]] : [])));
      for (const [id, a] of stacks) yield line("StackV1", { id: toImmichId(id), createdAt: iso(a.createdAt), updatedAt: iso(a.updatedAt), primaryAssetId: toImmichId(a.stack!.primaryAssetId), ownerId: userUuid(this.u.userId) });
    }
    if (streams.has("PartnerAssetsV2")) for (const { a, kind } of each) if (kind === "others") yield line("PartnerAssetV2", bare(a));
    if (streams.has("AlbumAssetsV2")) for (const { a, kind } of each) if (kind === "album") yield line("AlbumAssetCreateV2", bare(a));
    for (const [stream, of, type] of [["AssetExifsV1", "own", "AssetExifV1"], ["PartnerAssetExifsV1", "others", "PartnerAssetExifV1"], ["AlbumAssetExifsV1", "album", "AlbumAssetExifCreateV1"]] as const) {
      if (streams.has(stream)) for (const { a, kind } of each) if (kind === of) yield line(type, syncExif(a));
    }
  }

  /** Everything a search finds, oldest addition first, from a place in it. */
  private async *found(filter: object, from: string): AsyncGenerator<{ assets: FeedAsset[]; next: string }> {
    let cursor: string | null = from || null;
    do {
      const assets: FeedAsset[] = [];
      do {
        this.calls++;
        const res = await nativeFetch(this.r, this.u, "/photos/search", sending("POST", { ...filter, full: true, by: "addedAt", order: "asc", limit: PAGE, ...(cursor ? { cursor } : {}) }));
        const page = (await res.json().catch(() => null)) as { data?: FeedAsset[]; meta?: { cursor: string | null }; error?: { code: string } } | null;
        if (!res.ok || !page?.data) throw new NativeError(res.ok ? 502 : res.status, page?.error?.code ?? "upstream_error");
        assets.push(...page.data);
        cursor = page.meta?.cursor ?? null;
      } while (cursor && assets.length < PIECE);
      yield { assets, next: cursor ?? "" };
    } while (cursor);
  }

  private *album(a: PhotoAlbum, streams: Set<string>): Generator<string> {
    const id = toImmichId(a.id);
    const w = { id, name: a.name, description: a.description, createdAt: a.createdAt, updatedAt: a.updatedAt, thumbnailAssetId: a.coverAssetId ? toImmichId(a.coverAssetId) : null, isActivityEnabled: a.activity, order: a.order };
    if (streams.has("AlbumsV2")) yield line("AlbumV2", w);
    if (streams.has("AlbumsV3")) yield line("AlbumV3", { ...w, isPinned: false });
    if (!streams.has("AlbumUsersV1")) return;
    const people = [{ userId: a.ownerId, role: "owner" }, ...(a.members ?? [])];
    // Someone the app has not heard of: they have never signed in to this server.
    for (const p of people) {
      const user = syncUser(p.userId);
      if (this.sent.has(user.id)) continue;
      this.sent.add(user.id);
      yield line("UserV1", user);
    }
    for (const p of people) yield line("AlbumUserV1", { albumId: id, userId: userUuid(p.userId), role: p.role });
  }

  /** The photos in an album, a piece at a time; those of the person's own only if they may be news too. */
  private async *inAlbum(id: string, streams: Set<string>, whole: boolean): AsyncGenerator<string> {
    if (!["AlbumAssetsV2", "AlbumAssetExifsV1", "AlbumToAssetsV1"].some((t) => streams.has(t))) return;
    for await (const { assets } of this.found({ albumIds: [id] }, "")) {
      const shown = assets.filter((a) => a.visibility !== "locked");
      const late = shown.filter((a) => this.kind(a) !== "album" && (whole || a.updatedAt >= this.started));
      if (late.length) yield* this.photos(late, this.types);
      yield* this.photos(shown.filter((a) => this.kind(a) === "album"), streams);
      if (streams.has("AlbumToAssetsV1")) for (const a of shown) yield line("AlbumToAssetV1", { albumId: toImmichId(id), assetId: toImmichId(a.id) });
    }
  }

  /**
   * A group of streams whole, for a device that has none of them. Answers where
   * the feed was when it began; null if it has to go on another time.
   */
  private async *snapshot(name: "own" | "others" | "albums", missing: string[]): AsyncGenerator<string, number | null> {
    const streams = new Set(missing);
    const [was, ...rest] = (this.has.get(`Snap.${name}`)?.key ?? "").split(";");
    const again = was === missing.join(",");
    const began = again ? this.has.get(`Snap.${name}`)!.seq : this.top;
    const at = (key: string) => mark(`Snap.${name}`, began, `${missing.join(",")};${key}`);
    const from = again ? rest.join(";") : "";
    if (from === DONE) return began;
    // Before anything else: what changes while this is under way must be followed from here, even if it breaks at once.
    if (!again) yield at("");
    if (name === "albums") {
      // By id, so that the ones done are those before the one it stopped at.
      const all = (await this.ask<PhotoAlbum[]>("/photos/albums")).sort((a, b) => (a.id < b.id ? -1 : 1)).filter((a) => a.id > from);
      for (const a of all) {
        if (this.full()) return null;
        yield* this.album(a.shared ? await this.ask<PhotoAlbum>(`/photos/albums/${a.id}`) : a, streams);
        yield* this.inAlbum(a.id, streams, false);
        yield at(a.id);
      }
      yield at(DONE);
      return began;
    }
    const sources: [string, object][] = name === "own" ? [["mine", { whose: "mine", visibility: "unlocked", trashed: "any" }]] : [["library", { whose: "others", visibility: "unlocked", trashed: "any" }], ...[...this.sharers].sort().map((id): [string, object] => [id, { ownerId: id, visibility: "timeline" }])];
    const [source, cursor] = from.split(" ");
    const start = Math.max(0, sources.findIndex(([s]) => s === source));
    for (const [i, [id, filter]] of sources.entries()) {
      if (i < start) continue;
      for await (const { assets, next } of this.found(filter, i === start && source === id ? (cursor ?? "") : "")) {
        yield* this.photos(assets, streams);
        if (next || sources[i + 1]) yield at(next ? `${id} ${next}` : `${sources[i + 1]![0]} `);
        if (next && this.full()) return null;
      }
    }
    yield at(DONE);
    return began;
  }

  /** What a page of the feed says, for the streams that are behind it. */
  private async *page(changes: PhotoChange[], streams: Set<string>): AsyncGenerator<string> {
    const seen = await this.view([...new Set(changes.flatMap((c) => (c.op === "upsert" && c.kind === "asset" ? [c.id] : c.op === "upsert" && c.kind === "album_asset" ? [c.assetId] : [])))]);
    for (const c of changes) {
      if (c.kind !== "asset" || seen.has(c.id)) continue;
      const mine = c.op === "delete" && c.gone === true && this.alone.has(c.libraryId ?? "");
      if (streams.has("AssetsV2") || streams.has("PartnerAssetsV2") || streams.has("AlbumAssetsV2")) yield line(mine ? "AssetDeleteV1" : "PartnerAssetDeleteV1", { assetId: toImmichId(c.id) });
    }
    if (streams.has("StacksV1")) for (const c of changes) if (c.kind === "stack" && c.op === "delete") yield line("StackDeleteV1", { stackId: toImmichId(c.id) });
    yield* this.photos(seen.values(), streams);
    const albums = streams.has("AlbumsV2") || streams.has("AlbumsV3");
    for (const c of changes) if (c.kind === "album" && c.op === "delete" && albums) yield line("AlbumDeleteV1", { albumId: toImmichId(c.id) });
    for (const c of changes) if (c.kind === "album" && c.op === "upsert") yield* this.album(c.album, streams);
    if (streams.has("AlbumUsersV1")) for (const c of changes) if (c.kind === "album_member" && !this.isIn(changes, c.albumId, c.userId)) yield line("AlbumUserDeleteV1", { albumId: toImmichId(c.albumId), userId: userUuid(c.userId) });
    for (const c of changes) if (c.kind === "album" && c.op === "upsert" && c.joined) yield* this.inAlbum(c.id, streams, true);
    if (!streams.has("AlbumToAssetsV1")) return;
    for (const c of changes) {
      if (c.kind !== "album_asset") continue;
      const ids = { albumId: toImmichId(c.albumId), assetId: toImmichId(c.assetId) };
      yield c.op === "upsert" && seen.has(c.assetId) ? line("AlbumToAssetV1", ids) : line("AlbumToAssetDeleteV1", ids);
    }
  }

  /** Taken out of an album and let in again: they are in it. */
  private isIn = (changes: PhotoChange[], albumId: string, userId: string) => changes.some((c) => c.kind === "album" && c.op === "upsert" && c.id === albumId && c.album.members?.some((m) => m.userId === userId));
}

// ── the routes ──────────────────────────────────────────────────────────────

function answer(lines: AsyncGenerator<string>): Response {
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async pull(c) {
      try {
        let text = "";
        while (text.length < 65_536) {
          const { value, done } = await lines.next();
          if (done) {
            if (text) c.enqueue(enc.encode(text));
            return c.close();
          }
          text += value;
        }
        c.enqueue(enc.encode(text));
      } catch (err) {
        // The app keeps what it acknowledged and asks again from there.
        console.warn(JSON.stringify({ level: "warn", msg: "immich.sync_broken", error: err instanceof Error ? err.message : "unknown" }));
        c.error(err);
      }
    },
    cancel: () => void lines.return(undefined),
  });
  return new Response(body, { headers: { "content-type": "application/jsonlines+json", "cache-control": "no-store" } });
}

const reset = () => new Response(line("SyncResetV1", {}, "SyncResetV1|0|"), { headers: { "content-type": "application/jsonlines+json", "cache-control": "no-store" } });

on(
  "POST",
  "/sync/stream",
  signedIn(async (r, u) => {
    const session = sessionOf(u);
    const b = await bodyOf(r.request);
    const types = Array.isArray(b.types) ? b.types.filter((t): t is string => typeof t === "string") : [];
    if (types.length === 0) throw new ImmichError(400, "types is required");
    const c = controlScope(r.env, r.ctx);
    if (b.reset === true) await forget(r, u);
    const [has, device, roles, partners, now] = await Promise.all([
      places(r, u), c.first<{ resync: number }>("immich_session_device", { session_id: session }, { columns: ["resync"] }), rolesOn(r, u), nativeJson<PhotoPartners>(r, u, "/photos/partners"), nativeJson<PhotoChanges>(r, u, "/photos/changes?since=now"),
    ]);
    const top = Number(now.cursor);
    // Whose photos there are to see. When that changes, which is seldom, the phone
    // starts again. What is not theirs to see any more has to leave it; and it may
    // still have photos of someone new, from an album that was taken away, which
    // nobody has told it about since.
    // Someone who may only look at a library does not see its trash, so that counts too.
    const key = `${[...roles].map(([id, role]) => (role === "viewer" ? `${id}-` : id)).sort().join(",")};${partners.sharedBy.map((x) => x.userId).sort().join(",")}`;
    const had = has.get("Sources")?.key;
    if (device?.resync || (had !== undefined && had !== key) || [...has].some(([k, p]) => !k.startsWith("Feed.") && p.seq > top)) return reset();
    if (had === undefined) await c.atomically([c.upsertStatement("immich_sync_ack", ["session_id", "type"], { ...whose(r, u), type: "Sources", user_id: u.userId, ack: `Sources|0|${key}`, updated_at: Date.now() })]);
    return answer(together(new Sync(r, u, new Set(types), has, top).lines()));
  }),
);

on(
  "POST",
  "/sync/ack",
  signedIn(async (r, u) => {
    const { acks } = await bodyOf(r.request);
    if (!Array.isArray(acks) || acks.length > 1000 || !acks.every((a) => typeof a === "string")) throw new ImmichError(400, "acks: up to 1000 acknowledgments");
    const next = new Map<string, string>();
    for (const a of (acks as string[]).flatMap((x) => x.split("\n"))) {
      const m = ACK_RE.exec(a);
      if (!m) throw new ImmichError(400, "Invalid ack");
      if (m[1] === "SyncResetV1") return forget(r, u);
      if (/^(At|Snap\.(own|others|albums)|State\.[A-Za-z0-9]+|Feed\.(PeopleV1|AssetFacesV3)\.[0-9A-Z]{26})$/.test(m[1]!)) next.set(m[1]!, a);
    }
    const c = controlScope(r.env, r.ctx);
    if (next.size) await c.atomically([...next].slice(0, 50).map(([type, ack]) => c.upsertStatement("immich_sync_ack", ["session_id", "type"], { ...whose(r, u), type, user_id: u.userId, ack, updated_at: Date.now() })));
  }),
);

on("GET", "/sync/ack", signedIn(async (r, u) => {
  const has = await places(r, u);
  const done = new Set(has.get("At")?.key.split(",") ?? []);
  return Object.entries(STREAM_OF).filter(([type, stream]) => !type.includes("Delete") && done.has(stream)).map(([type]) => ({ type, ack: `At|${has.get("At")!.seq}|` }));
}));

/** The device has thrown away what it had of some types, or of all: they are sent whole again. */
on(
  "DELETE",
  "/sync/ack",
  signedIn(async (r, u) => {
    const { types } = await bodyOf(r.request);
    if (types === undefined) return forget(r, u);
    if (!Array.isArray(types)) throw new ImmichError(400, "types: a list");
    const streams = new Set(types.flatMap((t) => STREAM_OF[String(t)] ?? []));
    const c = controlScope(r.env, r.ctx);
    const has = await places(r, u);
    const at = has.get("At");
    const stmts = [];
    if (at) stmts.push(c.updateStatement("immich_sync_ack", { ...whose(r, u), type: "At" }, { ack: `At|${at.seq}|${at.key.split(",").filter((t) => !streams.has(t)).join(",")}` }));
    const gone = [...has.keys()].filter((k) => FOUND.some((t) => streams.has(t) && k.startsWith(`Feed.${t}.`))).concat([...streams].map((t) => `State.${t}`)).concat([[OWN, "own"], [OTHERS, "others"], [ALBUMS, "albums"]].flatMap(([g, n]) => ((g as string[]).some((t) => streams.has(t)) ? [`Snap.${n as string}`] : [])));
    if (gone.length) stmts.push(c.deleteStatement("immich_sync_ack", { ...whose(r, u), type: { in: gone } }));
    if (stmts.length) await c.atomically(stmts);
  }),
);
