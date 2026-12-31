import { searchWords, textMatch } from "./ai-results.js";
import { indexDb, type ShardEnv } from "./resolve.js";
import { TenancyError } from "./schema.js";
import type { TenantContext } from "./scope.js";

// Asking for many photos at once: a timeline, an archive, a search (photos-api
// design §2). Every question starts from whose photos may be in the answer:
// the libraries the caller found the person to be a member of, and the
// partners whose timeline they see.

export interface AssetFilter {
  /** Libraries whose photos are in the answer. */
  libraryIds: string[];
  /** People whose timeline is in it too. */
  partnerIds?: string[];
  /** Who is asking: another person's locked photos are never in it. */
  userId: string;
  /** Only their own, wherever they are; or only other people's in these libraries. */
  whose?: "mine" | "others";
  /** Their own photos in libraries they are not in (any more), and nothing else. */
  elsewhere?: boolean;
  /** `unlocked` is any but the locked ones. */
  visibility?: "timeline" | "archive" | "hidden" | "locked" | "unlocked";
  /** Not the moving half of a live photo; always so for `locked`, where it is locked with its still. */
  shown?: boolean;
  /**
   * In the trash, and not elsewhere: of these libraries, which are those the
   * person may change, and their own photos in any. Left out: not in the trash.
   */
  trashed?: string[];
  /** With `trashed`: those not in the trash too. */
  live?: boolean;
  trashedFrom?: number;
  trashedBefore?: number;
  updatedFrom?: number;
  updatedBefore?: number;
  /** Only these; and only the file with this SHA-1. */
  ids?: string[];
  checksumSha1?: string;
  /** In any of these albums, whoever added it: the caller has checked that they may see them. */
  albumIds?: string[];
  /** With all of these tags of the asker's. */
  tagIds?: string[];
  description?: string;
  /** With nothing known of these. */
  without?: (SuggestField | "rating")[];
  /** Exactly this many stars. */
  ratingIs?: number;
  /** At least this large. */
  minBytes?: number;
  favourite?: boolean;
  kinds?: string[];
  takenFrom?: number;
  takenBefore?: number;
  /** Added to PixelRoll in this time. */
  addedFrom?: number;
  addedBefore?: number;
  /** A tag's name, and every tag under it; the asker's own. */
  tag?: string;
  /** Words that must each be in its name, title, description, camera, place or tags. */
  words?: string[];
  /** Everyone of these is in it, by the faces found; and a model read these words in it. Known of photos in `libraryIds` only. */
  personIds?: string[];
  textInPhoto?: string;
  filename?: string;
  make?: string;
  model?: string;
  lensModel?: string;
  city?: string;
  state?: string;
  country?: string;
  /** At least this many stars. */
  rating?: number;
  hasPlace?: boolean;
  /** West, south, east, north. West is greater than east across the date line. */
  box?: [number, number, number, number];
  folder?: string;
  /** In no album at all. */
  loose?: boolean;
  /** One photo for each stack: the one that stands for it. */
  collapse?: boolean;
}

/** Columns a person can ask the values of. */
export const SUGGEST = { make: "a.exif ->> '$.make'", model: "a.exif ->> '$.model'", lensModel: "a.exif ->> '$.lensModel'", city: "l.city", state: "l.state", country: "l.country", owner: "a.owner_id" } as const;
export type SuggestField = keyof typeof SUGGEST;

export interface PlaceCount {
  country: string;
  state: string | null;
  city: string | null;
  n: number;
  /** The newest photo there. */
  cover: string;
}

/** Sorts after every character a name can have. */
const TOP = "\u{10FFFF}";

export interface AssetPage {
  order: "asc" | "desc";
  /** By when it was taken, or when it was added. */
  by?: "taken_at" | "created_at" | "size_bytes";
  limit: number;
  /** The last photo of the page before. */
  after?: { takenAt: number; id: string } | null;
  /** Or how many to pass over. */
  offset?: number;
  /** In no order at all, another each time. */
  shuffled?: boolean;
}

type Param = string | number;

/** `kept`: a favourite, in an album or a stack, edited, or one its owner said to keep. */
export interface TidyRow {
  id: string;
  library_id: string;
  checksum_sha1: string;
  taken_at: number;
  width: number | null;
  height: number | null;
  size_bytes: number;
  kept: number;
}
const KEPT = `(a.favourite = 1 OR EXISTS (SELECT 1 FROM photos_album_asset x WHERE x.asset_id = a.id AND x.tenant_id = a.tenant_id) OR EXISTS (SELECT 1 FROM photos_stack_asset x WHERE x.asset_id = a.id AND x.tenant_id = a.tenant_id)
  OR EXISTS (SELECT 1 FROM photos_picture_edit x WHERE x.asset_id = a.id AND x.tenant_id = a.tenant_id) OR EXISTS (SELECT 1 FROM photos_tidy_keep x WHERE x.asset_id = a.id AND x.tenant_id = a.tenant_id AND x.owner_id = a.owner_id))`;
const TIDY = `a.id, a.library_id, a.checksum_sha1, a.taken_at, a.width, a.height, a.size_bytes, ${KEPT} AS kept`;
/** How the names of screenshots begin, on Android, a Mac and Windows, in the languages most people have. */
const SCREENSHOT_NAMES = ["screenshot", "screen shot", "screen_shot", "bildschirmfoto", "capture d’écran", "capture d'écran", "captura de pantalla", "captura de tela", "captura de ecrã", "schermata", "schermafbeelding", "skärmavbild", "zrzut ekranu", "снимок экрана", "スクリーンショット", "스크린샷", "截屏", "截图", "螢幕截圖"];
/** iPhones and iPads, short side first. */
const APPLE_SCREENS = [
  "640x1136", "750x1334", "828x1792", "1125x2436", "1170x2532", "1179x2556", "1206x2622", "1242x2208", "1242x2688", "1260x2736", "1284x2778", "1290x2796", "1320x2868",
  "1488x2266", "1536x2048", "1620x2160", "1640x2360", "1668x2224", "1668x2388", "1668x2420", "2048x2732", "2064x2752",
];

export class AssetQuery {
  private readonly db: D1Database;

  constructor(
    private readonly env: ShardEnv,
    private readonly ctx: TenantContext,
  ) {
    this.db = indexDb(env, ctx.shardId);
  }

  private where(f: AssetFilter): { sql: string; params: Param[] } {
    const params: Param[] = [];
    const p = (v: Param) => (params.push(v), "?");
    const list = (v: string[]) => `(SELECT value FROM json_each(${p(JSON.stringify(v))}))`;
    const parts = [`a.tenant_id = ${p(this.ctx.tenantId)}`];
    // Parameters are bound in the order they are written, so each part is written as it is made.
    if (f.albumIds) parts.push(`a.visibility <> 'locked' AND EXISTS (SELECT 1 FROM photos_album_asset x WHERE x.asset_id = a.id AND x.tenant_id = ${p(this.ctx.tenantId)} AND x.album_id IN ${list(f.albumIds)})`);
    // Which of an album's photos are someone else's favourites, or in their trash, is not told.
    if (!f.albumIds || f.favourite !== undefined || f.trashed) {
      const own = f.whose === "mine"
        ? `a.owner_id = ${p(f.userId)}`
        : f.elsewhere
        ? `a.owner_id = ${p(f.userId)} AND a.library_id NOT IN ${list(f.libraryIds)}`
        : `a.library_id IN ${list(f.libraryIds)} AND (a.visibility <> 'locked' OR a.owner_id = ${p(f.userId)})`;
      parts.push(f.partnerIds?.length ? `((${own}) OR (a.owner_id IN ${list(f.partnerIds)} AND a.visibility = 'timeline' AND a.trashed_at IS NULL))` : own);
    }
    if (f.whose === "others") parts.push(`a.owner_id <> ${p(f.userId)}`);
    if (this.env.LIBRARY_SCOPE) parts.push(`a.library_id IN ${list([...this.env.LIBRARY_SCOPE])}`);
    if (f.visibility) parts.push(f.visibility === "unlocked" ? "a.visibility <> 'locked'" : `a.visibility = ${p(f.visibility)}`);
    if (f.shown) parts.push("a.visibility <> 'hidden'");
    if (f.shown || f.visibility === "locked") {
      parts.push(`(a.visibility <> 'locked' OR NOT EXISTS (SELECT 1 FROM photos_asset_media m WHERE m.tenant_id = ${p(this.ctx.tenantId)} AND m.motion_asset_id = a.id))`);
      parts.push(`(a.visibility <> 'locked' OR NOT EXISTS (SELECT 1 FROM photos_picture_edit e WHERE e.tenant_id = ${p(this.ctx.tenantId)} AND e.picture_id = a.id))`);
    }
    if (f.trashed) parts.push(`(${f.live ? "a.trashed_at IS NULL OR " : ""}(a.trashed_at IS NOT NULL AND (a.owner_id = ${p(f.userId)} OR a.library_id IN ${list(f.trashed)})))`);
    else parts.push("a.trashed_at IS NULL");
    for (const [from, before, column] of [[f.trashedFrom, f.trashedBefore, "a.trashed_at"], [f.updatedFrom, f.updatedBefore, "a.updated_at"]] as const) {
      if (from !== undefined) parts.push(`${column} >= ${p(from)}`);
      if (before !== undefined) parts.push(`${column} < ${p(before)}`);
    }
    if (f.ids) parts.push(`a.id IN ${list(f.ids)}`);
    if (f.checksumSha1) parts.push(`a.checksum_sha1 = ${p(f.checksumSha1)}`);
    if (f.minBytes !== undefined) parts.push(`a.size_bytes >= ${p(f.minBytes)}`);
    if (f.ratingIs !== undefined) parts.push(`(a.exif ->> '$.rating') = ${p(f.ratingIs)}`);
    if (f.tagIds?.length) parts.push(`(SELECT count(*) FROM photos_asset_tag x JOIN photos_tag g ON g.id = x.tag_id WHERE x.asset_id = a.id AND x.tenant_id = ${p(this.ctx.tenantId)} AND g.owner_id = ${p(f.userId)} AND g.id IN ${list(f.tagIds)}) = ${p(f.tagIds.length)}`);
    for (const k of f.without ?? []) {
      const column = k === "rating" ? "a.exif ->> '$.rating'" : SUGGEST[k];
      parts.push(column.startsWith("l.") ? `NOT EXISTS (SELECT 1 FROM photos_asset_place l WHERE l.asset_id = a.id AND l.tenant_id = ${p(this.ctx.tenantId)} AND ${column} IS NOT NULL)` : `(${column}) IS NULL`);
    }
    if (f.favourite !== undefined) parts.push(`a.favourite = ${p(f.favourite ? 1 : 0)}`);
    if (f.kinds?.length) parts.push(`a.kind IN ${list(f.kinds)}`);
    if (f.takenFrom !== undefined) parts.push(`a.taken_at >= ${p(f.takenFrom)}`);
    if (f.takenBefore !== undefined) parts.push(`a.taken_at < ${p(f.takenBefore)}`);
    if (f.addedFrom !== undefined) parts.push(`a.created_at >= ${p(f.addedFrom)}`);
    if (f.addedBefore !== undefined) parts.push(`a.created_at < ${p(f.addedBefore)}`);
    const t = () => p(this.ctx.tenantId);
    if (f.tag !== undefined) {
      parts.push(
        `EXISTS (SELECT 1 FROM photos_asset_tag x JOIN photos_tag g ON g.id = x.tag_id WHERE x.asset_id = a.id AND x.tenant_id = ${t()} AND g.owner_id = ${p(f.userId)} AND (g.name = ${p(f.tag)} COLLATE NOCASE OR substr(g.name, 1, ${p([...f.tag].length + 1)}) = ${p(`${f.tag}/`)} COLLATE NOCASE))`,
      );
    }
    // Not LIKE: D1 takes patterns of 50 bytes at most.
    const holds = (column: string, text: string) => `instr(lower(${column}), ${p(text.toLowerCase())}) > 0`;
    for (const w of f.words ?? []) {
      const has = (column: string) => holds(column, w);
      parts.push(
        `(${has("a.original_name")} OR ${["title", "description", "make", "model"].map((k) => has(`(a.exif ->> '$.${k}')`)).join(" OR ")}
          OR EXISTS (SELECT 1 FROM photos_asset_place l WHERE l.asset_id = a.id AND l.tenant_id = ${t()} AND (${has("l.city")} OR ${has("l.state")}))
          OR EXISTS (SELECT 1 FROM photos_asset_tag x JOIN photos_tag g ON g.id = x.tag_id WHERE x.asset_id = a.id AND x.tenant_id = ${t()} AND g.owner_id = ${p(f.userId)} AND ${has("g.name")}))`,
      );
    }
    // What models found is for a library's members: not for a partner, or whoever sees one album.
    if (f.personIds?.length || f.textInPhoto) parts.push(`a.library_id IN ${list(f.libraryIds)}`);
    for (const id of f.personIds ?? []) parts.push(`a.id IN (SELECT x.asset_id FROM photos_face x WHERE x.tenant_id = ${t()} AND x.person_id = ${p(id)})`);
    if (f.textInPhoto) {
      const words = searchWords(f.textInPhoto);
      const { match, short } = textMatch(f.libraryIds, words);
      parts.push(
        words.length && f.libraryIds.length
          ? `a.id IN (SELECT x.asset_id FROM photos_ai_text w JOIN photos_ai_result x ON x.seq = w.rowid WHERE w.photos_ai_text MATCH ${p(match)} AND x.tenant_id = ${t()} AND x.task = 'ocr' AND NOT EXISTS (SELECT 1 FROM json_each(${p(short)}) s WHERE instr(w.body, s.value) = 0))`
          : "0",
      );
    }
    if (f.filename) parts.push(holds("a.original_name", f.filename));
    if (f.description) parts.push(holds("(a.exif ->> '$.description')", f.description));
    for (const k of ["make", "model", "lensModel"] as const) if (f[k]) parts.push(`a.exif ->> '$.${k}' = ${p(f[k])} COLLATE NOCASE`);
    if (f.city ?? f.state ?? f.country) {
      const same = (["city", "state", "country"] as const).filter((k) => f[k]).map((k) => `l.${k} = ${p(f[k]!)} COLLATE NOCASE`);
      parts.push(`EXISTS (SELECT 1 FROM photos_asset_place l WHERE ${same.join(" AND ")} AND l.asset_id = a.id AND l.tenant_id = ${t()})`);
    }
    if (f.rating !== undefined) parts.push(`(a.exif ->> '$.rating') >= ${p(f.rating)}`);
    if (f.hasPlace !== undefined) parts.push(`a.geo_lat IS ${f.hasPlace ? "NOT " : ""}NULL`);
    if (f.box) {
      const [w, s, e, n] = f.box;
      parts.push(`a.geo_lat BETWEEN ${p(s)} AND ${p(n)}`, w <= e ? `a.geo_lon BETWEEN ${p(w)} AND ${p(e)}` : `(a.geo_lon >= ${p(w)} OR a.geo_lon <= ${p(e)})`);
    }
    if (f.folder !== undefined) parts.push(`EXISTS (SELECT 1 FROM photos_asset_folder d WHERE d.asset_id = a.id AND d.tenant_id = ${t()} AND d.folder = ${p(f.folder)})`);
    if (f.loose) parts.push(`NOT EXISTS (SELECT 1 FROM photos_album_asset x WHERE x.asset_id = a.id AND x.tenant_id = ${t()})`);
    if (f.collapse) {
      // Where the one that stands for a stack is not shown at all, the first of those that are does.
      const first = this.env.LIBRARY_SCOPE
        ? ` AND EXISTS (SELECT 1 FROM photos_stack_asset y JOIN photos_asset b ON b.id = y.asset_id WHERE y.stack_id = k.id AND y.tenant_id = ${t()} AND b.library_id IN ${list([...this.env.LIBRARY_SCOPE])} AND (b.id = k.primary_asset_id OR b.id < a.id))`
        : "";
      parts.push(`NOT EXISTS (SELECT 1 FROM photos_stack_asset x JOIN photos_stack k ON k.id = x.stack_id WHERE x.asset_id = a.id AND k.primary_asset_id <> a.id${first} AND x.tenant_id = ${t()})`);
    }
    return { sql: parts.join(" AND "), params };
  }

  /** How many photos in each month (UTC), newest first. */
  async buckets(f: AssetFilter): Promise<{ bucket: string; n: number }[]> {
    const w = this.where(f);
    const res = await this.db
      .prepare(`SELECT strftime('%Y-%m', a.taken_at / 1000, 'unixepoch') AS bucket, count(*) AS n FROM photos_asset a WHERE ${w.sql} GROUP BY 1 ORDER BY 1 DESC`)
      .bind(...w.params)
      .all<{ bucket: string; n: number }>();
    return res.results;
  }

  /**
   * The same months, each with one photo to stand for it: the newest favourite
   * of this person's own, or else the newest photo. Null where no photo of the
   * month has a picture yet. Which are other people's favourites is not told.
   */
  async bucketCovers(f: AssetFilter): Promise<{ bucket: string; n: number; cover: string | null }[]> {
    const w = this.where(f);
    // SQLite gives a bare column the value of the row that has the max(). A favourite outranks any date a photo can have.
    const rank = `CASE WHEN a.pipeline_state = 'done' AND a.visibility <> 'locked' AND a.trashed_at IS NULL AND m.still IS NOT 'icon' THEN a.taken_at + (a.favourite = 1 AND a.owner_id = ?) * 1000000000000000 END`;
    const res = await this.db
      .prepare(
        `SELECT strftime('%Y-%m', a.taken_at / 1000, 'unixepoch') AS bucket, count(*) AS n, a.id AS id, max(${rank}) AS rank
         FROM photos_asset a LEFT JOIN photos_asset_media m ON m.asset_id = a.id AND m.tenant_id = a.tenant_id WHERE ${w.sql} GROUP BY 1 ORDER BY 1 DESC`,
      )
      .bind(f.userId, ...w.params)
      .all<{ bucket: string; n: number; id: string; rank: number | null }>();
    return res.results.map((r) => ({ bucket: r.bucket, n: r.n, cover: r.rank === null ? null : r.id }));
  }

  async page<R extends { id: string; taken_at: number }>(f: AssetFilter, o: AssetPage): Promise<R[]> {
    if (!Number.isInteger(o.limit) || o.limit < 1 || o.limit > 1000) throw new TenancyError("limit must be 1..1000");
    const w = this.where(f);
    const by = o.by === "created_at" ? "a.created_at" : o.by === "size_bytes" ? "a.size_bytes" : "a.taken_at";
    const [op, dir] = o.order === "asc" ? [">", "ASC"] : ["<", "DESC"];
    if (o.after) {
      w.sql += ` AND (${by}, a.id) ${op} (?, ?)`;
      w.params.push(o.after.takenAt, o.after.id);
    }
    const res = await this.db.prepare(`SELECT a.* FROM photos_asset a WHERE ${w.sql} ORDER BY ${o.shuffled ? "random()" : `${by} ${dir}, a.id ${dir}`} LIMIT ? OFFSET ?`).bind(...w.params, o.limit, o.offset ?? 0).all<R>();
    return res.results;
  }

  async stats(f: AssetFilter): Promise<{ total: number; images: number; videos: number; bytes: number }> {
    const w = this.where(f);
    const row = await this.db
      .prepare(`SELECT count(*) AS total, sum(a.kind = 'video') AS videos, sum(a.size_bytes) AS bytes FROM photos_asset a WHERE ${w.sql}`)
      .bind(...w.params)
      .first<{ total: number; videos: number | null; bytes: number | null }>();
    const [total, videos] = [row?.total ?? 0, row?.videos ?? 0];
    return { total, videos, images: total - videos, bytes: row?.bytes ?? 0 };
  }

  /**
   * The first photos of each of these days, as the camera's own calendar had
   * them. `from` and `before` hold the day wherever on Earth it was: they make
   * each day one seek in the timeline's index. CROSS JOIN keeps SQLite to that
   * order: the other way round it reads every photo for every day.
   */
  async days<R>(f: AssetFilter, days: { day: string; from: number; before: number }[], perDay: number): Promise<(R & { day: string })[]> {
    const w = this.where(f);
    const zone = "CASE WHEN a.tz IS NULL THEN 0 ELSE (CASE substr(a.tz, 1, 1) WHEN '-' THEN -60 ELSE 60 END) * (substr(a.tz, 2, 2) * 60 + substr(a.tz, 5, 2)) END";
    const res = await this.db
      .prepare(
        `SELECT * FROM (SELECT a.*, s.value ->> 2 AS day, row_number() OVER (PARTITION BY s.key ORDER BY a.taken_at, a.id) AS place
         FROM json_each(?) s CROSS JOIN photos_asset a ON a.taken_at >= (s.value ->> 0) AND a.taken_at < (s.value ->> 1) AND date(a.taken_at / 1000 + ${zone}, 'unixepoch') = (s.value ->> 2)
         WHERE ${w.sql}) WHERE place <= ? ORDER BY day DESC, place`,
      )
      .bind(JSON.stringify(days.map((d) => [d.from, d.before, d.day])), ...w.params, perDay)
      .all<R & { day: string }>();
    return res.results;
  }

  /**
   * Files that are in more than one library of these. What is kept (see
   * TidyRow) is in the answer too, because the other one can go for it.
   */
  async sameFiles(f: AssetFilter, limit: number): Promise<TidyRow[]> {
    const [w, v] = [this.where(f), this.where(f)];
    const res = await this.db
      .prepare(`SELECT ${TIDY} FROM photos_asset a WHERE ${w.sql} AND a.checksum_sha1 IN (SELECT a.checksum_sha1 FROM photos_asset a WHERE ${v.sql} GROUP BY 1 HAVING count(*) > 1) ORDER BY a.taken_at DESC, a.id DESC LIMIT ?`)
      .bind(...w.params, ...v.params, limit)
      .all<TidyRow>();
    return res.results;
  }

  /** Pictures of a screen, by what a phone or computer calls them, or by an iPhone's size: it numbers them as it does photos, but they are PNG and know no camera. None that is kept. */
  async screenshots(f: AssetFilter, limit: number): Promise<TidyRow[]> {
    const w = this.where(f);
    const res = await this.db
      .prepare(
        `SELECT ${TIDY} FROM photos_asset a WHERE ${w.sql} AND a.kind = 'image' AND NOT ${KEPT} AND a.exif ->> '$.make' IS NULL AND (
           EXISTS (SELECT 1 FROM json_each(?) s WHERE instr(lower(a.original_name), s.value) = 1)
           OR (a.mime = 'image/png' AND lower(a.original_name) GLOB 'img_[0-9][0-9][0-9][0-9]*' AND min(a.width, a.height) || 'x' || max(a.width, a.height) IN (SELECT value FROM json_each(?))))
         ORDER BY a.taken_at DESC, a.id DESC LIMIT ?`,
      )
      .bind(...w.params, JSON.stringify(SCREENSHOT_NAMES), JSON.stringify(APPLE_SCREENS), limit)
      .all<TidyRow>();
    return res.results;
  }

  /** When and where each photo with a place was taken, the newest first, and no more: for finding journeys. */
  async placed(f: AssetFilter, limit: number, after?: { takenAt: number; id: string }): Promise<{ id: string; taken_at: number; tz: string | null; lat: number; lon: number; city: string | null; country: string | null }[]> {
    const w = this.where({ ...f, hasPlace: true });
    const res = await this.db
      .prepare(
        `SELECT a.id, a.taken_at, a.tz, a.geo_lat AS lat, a.geo_lon AS lon, l.city, l.country FROM photos_asset a LEFT JOIN photos_asset_place l ON l.asset_id = a.id
         WHERE ${w.sql}${after ? " AND (a.taken_at, a.id) < (?, ?)" : ""} ORDER BY a.taken_at DESC, a.id DESC LIMIT ?`,
      )
      .bind(...w.params, ...(after ? [after.takenAt, after.id] : []), limit)
      .all<{ id: string; taken_at: number; tz: string | null; lat: number; lon: number; city: string | null; country: string | null }>();
    return res.results;
  }

  /** Every photo with a place, for a map; `limit` and a few fields each, because there can be many. */
  async markers(f: AssetFilter, limit: number): Promise<{ id: string; lat: number; lon: number; city: string | null; state: string | null; country: string | null }[]> {
    const w = this.where({ ...f, hasPlace: true });
    const res = await this.db
      .prepare(`SELECT a.id, a.geo_lat AS lat, a.geo_lon AS lon, l.city, l.state, l.country FROM photos_asset a LEFT JOIN photos_asset_place l ON l.asset_id = a.id WHERE ${w.sql} ORDER BY a.taken_at DESC, a.id DESC LIMIT ?`)
      .bind(...w.params, limit)
      .all<{ id: string; lat: number; lon: number; city: string | null; state: string | null; country: string | null }>();
    return res.results;
  }

  /** The same photos gathered into cells of `cell` degrees: how many, where their middle is, and the newest. */
  async clusters(f: AssetFilter, cell: number, limit: number): Promise<{ n: number; lat: number; lon: number; cover: string }[]> {
    const w = this.where({ ...f, hasPlace: true });
    // SQLite gives a bare column the value of the row that has the max().
    const res = await this.db
      .prepare(
        `SELECT count(*) AS n, avg(a.geo_lat) AS lat, avg(a.geo_lon) AS lon, a.id AS cover, max(a.taken_at) AS at FROM photos_asset a WHERE ${w.sql}
         GROUP BY cast((a.geo_lat + 90) / ? AS INTEGER), cast((a.geo_lon + 180) / ? AS INTEGER) ORDER BY n DESC LIMIT ?`,
      )
      .bind(...w.params, cell, cell, limit)
      .all<{ n: number; lat: number; lon: number; cover: string }>();
    return res.results;
  }

  /** Where photos were taken: countries, or the towns of one. */
  async places(f: AssetFilter, country?: string): Promise<PlaceCount[]> {
    const w = this.where(f);
    const res = await this.db
      .prepare(
        `SELECT l.country, ${country ? "l.state, l.city" : "NULL AS state, NULL AS city"}, count(*) AS n, a.id AS cover, max(a.taken_at) AS at
         FROM photos_asset_place l JOIN photos_asset a ON a.id = l.asset_id WHERE ${w.sql}${country ? " AND l.country = ?" : ""}
         GROUP BY l.country${country ? ", l.state, l.city" : ""} ORDER BY n DESC, l.country${country ? ", l.city" : ""} LIMIT 1000`,
      )
      .bind(...w.params, ...(country ? [country] : []))
      .all<PlaceCount>();
    return res.results;
  }

  /** The values a field has, the most common first, for a search box. */
  async suggest(f: AssetFilter, field: SuggestField, prefix: string, limit: number): Promise<{ value: string; n: number; cover: string }[]> {
    const w = this.where(f);
    const column = SUGGEST[field];
    const place = column.startsWith("l.");
    const res = await this.db
      .prepare(
        `SELECT ${column} AS value, count(*) AS n, a.id AS cover, max(a.taken_at) AS at FROM photos_asset a${place ? " JOIN photos_asset_place l ON l.asset_id = a.id" : ""}
         WHERE ${w.sql} AND ${column} IS NOT NULL AND substr(lower(${column}), 1, ?) = ? GROUP BY 1 ORDER BY n DESC, 1 LIMIT ?`,
      )
      .bind(...w.params, [...prefix].length, prefix.toLowerCase(), limit)
      .all<{ value: string; n: number; cover: string }>();
    return res.results;
  }

  /** Every folder that has a photo right in it. */
  async folderPaths(f: AssetFilter): Promise<string[]> {
    const w = this.where(f);
    const res = await this.db.prepare(`SELECT DISTINCT d.folder FROM photos_asset_folder d JOIN photos_asset a ON a.id = d.asset_id WHERE ${w.sql} ORDER BY 1 LIMIT 10000`).bind(...w.params).all<{ folder: string }>();
    return res.results.map((r) => r.folder);
  }

  /** How much each person has in some libraries: counts and bytes, and nothing of what they are. */
  async usage(libraryIds: string[]): Promise<{ owner: string; photos: number; videos: number; photo_bytes: number; video_bytes: number }[]> {
    const res = await this.db
      .prepare(
        `SELECT a.owner_id AS owner, sum(a.kind <> 'video') AS photos, sum(a.kind = 'video' AND a.visibility <> 'hidden') AS videos,
           sum(CASE WHEN a.kind <> 'video' THEN a.size_bytes ELSE 0 END) AS photo_bytes, sum(CASE WHEN a.kind = 'video' THEN a.size_bytes ELSE 0 END) AS video_bytes
         FROM photos_asset a WHERE a.tenant_id = ? AND a.library_id IN (SELECT value FROM json_each(?)) GROUP BY 1`,
      )
      .bind(this.ctx.tenantId, JSON.stringify(libraryIds))
      .all<{ owner: string; photos: number; videos: number; photo_bytes: number; video_bytes: number }>();
    return res.results;
  }

  /** The folders right under a path, and how many photos are in or below each. */
  async folders(f: AssetFilter, under: string): Promise<{ name: string; n: number }[]> {
    const w = this.where(f);
    const start = under ? `${under}/` : "";
    const at = [...start].length + 1; // SQLite counts characters
    const res = await this.db
      .prepare(
        `SELECT CASE WHEN instr(substr(d.folder, ?), '/') > 0 THEN substr(substr(d.folder, ?), 1, instr(substr(d.folder, ?), '/') - 1) ELSE substr(d.folder, ?) END AS name, count(*) AS n
         FROM photos_asset_folder d JOIN photos_asset a ON a.id = d.asset_id WHERE d.folder >= ? AND d.folder < ? AND ${w.sql} GROUP BY 1 HAVING name <> '' ORDER BY 1 LIMIT 1000`,
      )
      .bind(at, at, at, at, start, start + TOP, ...w.params)
      .all<{ name: string; n: number }>();
    return res.results;
  }
}
