import { toImmichId } from "@saas/contracts/immich-ids";
import { asFeed, iso, localDateTime, syncAsset, TZ_RE, type FeedAsset } from "./assets.js";
import { userIdOf, userUuid, type AppUser } from "./auth.js";
import { signedIn } from "./groups.js";
import { ImmichError, immichJson } from "./http.js";
import { find, months, timelineFilter } from "./search.js";
import { on, type ServerRequest } from "./surface.js";
import { visitorAssets } from "./visitor.js";

// The timeline, a month at a time (PX-20, PXK-7).

const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])/;
const MOST = 20_000;

/** The month a visitor sees a photo under: the one it was where it was taken. */
const monthOf = (a: FeedAsset) => localDateTime(a.takenAt, a.tz).slice(0, 7);
const bucketsWire = (all: { bucket: string; count: number }[], order: string | null) =>
  all.sort((a, b) => (a.bucket < b.bucket ? 1 : -1) * (order === "asc" ? -1 : 1)).map((b) => ({ timeBucket: `${b.bucket}-01`, count: b.count }));

/** One list for each thing known of the photos. */
function bucketWire(assets: FeedAsset[], stacked: boolean, places: boolean): Response {
  const each = <T>(f: (a: FeedAsset) => T) => assets.map(f);
  return immichJson({
    id: each((a) => toImmichId(a.id)), ownerId: each((a) => userUuid(a.ownerId)), isImage: each((a) => a.kind !== "video"), isFavorite: each((a) => a.favourite), isTrashed: each((a) => a.trashedAt !== null),
    visibility: each((a) => a.visibility), fileCreatedAt: each((a) => iso(a.takenAt)), createdAt: each((a) => iso(a.createdAt)),
    localOffsetHours: each((a) => {
      const m = a.tz ? TZ_RE.exec(a.tz) : null;
      return m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) + Number(m[3]) / 60) : 0;
    }),
    duration: each((a) => a.durationMs), ratio: each((a) => (a.width && a.height ? a.width / a.height : 1)), thumbhash: each(() => null), projectionType: each(() => null),
    livePhotoVideoId: each((a) => syncAsset(a).livePhotoVideoId), city: each((a) => a.place?.city ?? null), country: each((a) => a.place?.countryName ?? null),
    ...(stacked ? { stack: each((a) => (a.stack ? [toImmichId(a.stack.id), String(a.stack.count)] : null)) } : {}),
    ...(places ? { latitude: each((a) => a.geo?.lat ?? null), longitude: each((a) => a.geo?.lon ?? null) } : {}),
  });
}

const filterOf = (r: ServerRequest, u: AppUser) => timelineFilter(r.url.searchParams, { me: u.userId, of: userIdOf });

on(
  "GET",
  "/timeline/buckets",
  signedIn(
    async (r, u) => {
      const f = filterOf(r, u);
      return f ? bucketsWire(await months(r, u, f), r.url.searchParams.get("order")) : [];
    },
    async (r, v) => {
      const out = new Map<string, number>();
      for (const a of await visitorAssets(r, v)) out.set(monthOf(asFeed(v, a)), (out.get(monthOf(asFeed(v, a))) ?? 0) + 1);
      return bucketsWire([...out].map(([bucket, count]) => ({ bucket, count })), r.url.searchParams.get("order"));
    },
  ),
);

on(
  "GET",
  "/timeline/bucket",
  signedIn(
    async (r, u) => {
      const q = r.url.searchParams;
      const [, y, m] = MONTH_RE.exec(q.get("timeBucket") ?? "") ?? [];
      if (!y) throw new ImmichError(400, "timeBucket is required");
      const f = filterOf(r, u);
      // Months are UTC's, as in the native timeline.
      const range = { takenAfter: iso(Date.UTC(Number(y), Number(m) - 1)), takenBefore: iso(Date.UTC(Number(y), Number(m))) };
      return bucketWire(f ? await find(r, u, { ...f, ...range, order: q.get("order") === "asc" ? "asc" : "desc" }, MOST) : [], q.get("withStacked") === "true", q.get("withCoordinates") === "true");
    },
    async (r, v) => {
      const month = MONTH_RE.exec(r.url.searchParams.get("timeBucket") ?? "")?.[0];
      if (!month) throw new ImmichError(400, "timeBucket is required");
      return bucketWire((await visitorAssets(r, v)).map((a) => asFeed(v, a)).filter((a) => monthOf(a) === month), false, false);
    },
  ),
);
