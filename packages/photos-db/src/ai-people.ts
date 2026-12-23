import { SHOWABLE } from "./ai-jobs.js";
import { plain } from "./ai-results.js";
import { newId } from "./ids.js";
import { indexDb, type ShardEnv } from "./resolve.js";
import type { TenantContext } from "./scope.js";

// Faces and people of one tenant (ai-integrations design §1; PXI-9, PXI-10).
// A class of its own because it moves many faces at once and records each
// change for syncing devices in the same batch, which the general scope does
// not do. The same rule holds: every statement carries the tenant of a context
// that only resolve.ts can make.

export interface NewFace {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  score: number;
  /** Base64 of 8-bit numbers. */
  embedding: string;
}

export interface FaceRow {
  id: string;
  asset_id: string;
  image_width: number;
  image_height: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  person_id: string | null;
}

export interface PersonRow {
  id: string;
  library_id: string;
  name: string;
  birth_date: string | null;
  hidden: number;
  favourite: number;
  color: string | null;
  cover_face_id: string | null;
  /** The cover, unless its photo is locked away from whoever asks. */
  shown_cover: string | null;
  created_at: number;
  updated_at: number;
  /** Photos of them that can be shown. */
  n: number;
}

export interface WaitingFace {
  seq: number;
  model_id: string;
  embedding: string;
}

const FACE = "id, asset_id, image_width, image_height, x1, y1, x2, y2, person_id";
/** How much two boxes overlap, as a share of both together, before they are the same face. */
const SAME_FACE = 0.5;
/** What the ids of new faces start with until those they replace are gone; never seen outside a batch. */
const NEW = "fac_~";
const DONE = `SELECT model_id, asset_id, updated_at AS at FROM photos_ai_job WHERE tenant_id = ?1 AND library_id = ?2 AND task = 'faces' AND state = 'done'
  UNION ALL SELECT model_id, asset_id, created_at FROM photos_face WHERE tenant_id = ?1 AND library_id = ?2`;
/** Is a face there for `me`? Its photo has to be, and a locked photo is only there for its owner. */
const there = (face: string, me: string): string => `EXISTS (SELECT 1 FROM photos_asset la WHERE la.id = ${face}.asset_id AND la.tenant_id = ?1 AND (la.visibility <> 'locked' OR la.owner_id = ${me}))`;
/** Is a person there for `me`? Not when all there is of them is in photos that are not; one made by hand, without a face yet, is. */
const known = (person: string, me: string): string => `(NOT EXISTS (SELECT 1 FROM photos_face k WHERE k.tenant_id = ?1 AND k.person_id = ${person}.id)
      OR EXISTS (SELECT 1 FROM photos_face k WHERE k.tenant_id = ?1 AND k.person_id = ${person}.id AND ${there("k", me)}))`;
const TICK = "(tenant_id, library_id, entity, entity_id, op, at)";

function overlap(a: FaceRow, b: NewFace, w: number, h: number): number {
  const [ax1, ay1, ax2, ay2] = [a.x1 / a.image_width, a.y1 / a.image_height, a.x2 / a.image_width, a.y2 / a.image_height];
  const [bx1, by1, bx2, by2] = [b.x1 / w, b.y1 / h, b.x2 / w, b.y2 / h];
  const both = Math.max(0, Math.min(ax2, bx2) - Math.max(ax1, bx1)) * Math.max(0, Math.min(ay2, by2) - Math.max(ay1, by1));
  const all = (ax2 - ax1) * (ay2 - ay1) + (bx2 - bx1) * (by2 - by1) - both;
  return all > 0 ? both / all : 0;
}

export class AiPeople {
  constructor(
    private readonly db: D1Database,
    private readonly ctx: TenantContext,
  ) {}

  private bind(sql: string, ...params: (string | number | null)[]): D1PreparedStatement {
    return this.db.prepare(sql).bind(this.ctx.tenantId, ...params);
  }

  /**
   * The faces a model found in a photo, in place of those known before. A face
   * in the same spot keeps its id and its person, so names outlive a new model.
   * Whose it is is read inside the batch, so what someone decides meanwhile
   * stands. Run them in one batch.
   */
  async saveFacesStatements(v: { libraryId: string; assetId: string; modelId: string; imageWidth: number; imageHeight: number; faces: NewFace[] }, now: number): Promise<D1PreparedStatement[]> {
    const old = (await this.bind(`SELECT ${FACE} FROM photos_face WHERE tenant_id = ?1 AND asset_id = ?2`, v.assetId).all<FaceRow>()).results;
    const left = new Set(old);
    const rows = v.faces.map((f) => {
      let best: FaceRow | null = null;
      let most = SAME_FACE;
      for (const o of left) {
        const s = overlap(o, f, v.imageWidth, v.imageHeight);
        if (s >= most) [best, most] = [o, s];
      }
      if (best) left.delete(best);
      return [best?.id ?? newId("fac", now), f.x1, f.y1, f.x2, f.y2, f.score, f.embedding];
    });
    const out: D1PreparedStatement[] = old.length ? [this.tickPeople("f.asset_id = ?3", now, v.assetId)] : [];
    const gone = this.bind(`DELETE FROM photos_face WHERE tenant_id = ?1 AND asset_id = ?2 AND id NOT LIKE '${NEW}%'`, v.assetId);
    if (rows.length === 0) out.push(gone);
    // A hundred faces with embeddings are under 200 KB, far from what one value may hold.
    if (rows.length) {
      out.push(
        this.bind(
          `INSERT INTO photos_face (tenant_id, library_id, asset_id, model_id, image_width, image_height, created_at, id, x1, y1, x2, y2, score, embedding, person_id, by_user)
           SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, '${NEW}' || substr(n.value ->> 0, 5), n.value ->> 1, n.value ->> 2, n.value ->> 3, n.value ->> 4, n.value ->> 5, n.value ->> 6, p.id, coalesce(o.by_user, 0)
           FROM json_each(?8) n LEFT JOIN photos_face o ON o.id = n.value ->> 0 AND o.tenant_id = ?1 LEFT JOIN photos_person p ON p.id = o.person_id AND p.tenant_id = ?1`,
          v.libraryId, v.assetId, v.modelId, v.imageWidth, v.imageHeight, now, JSON.stringify(rows),
        ),
        gone,
        this.bind(`UPDATE photos_face SET id = 'fac_' || substr(id, ${NEW.length + 1}) WHERE tenant_id = ?1 AND asset_id = ?2 AND id LIKE '${NEW}%'`, v.assetId),
        this.tick(v.libraryId, "face", rows.map((r) => String(r[0])), "upsert", now),
      );
    }
    if (left.size) out.push(this.tick(v.libraryId, "face", [...left].map((o) => o.id), "delete", now));
    if (old.length) out.push(...this.tidyStatements(v.libraryId, now));
    return out;
  }

  /** Put first in a batch, it undoes the whole batch unless all these people are still there. */
  private thereStatement(libraryId: string, ids: string[]): D1PreparedStatement {
    return this.bind(
      "SELECT json(CASE WHEN (SELECT count(*) FROM photos_person WHERE tenant_id = ?1 AND library_id = ?2 AND id IN (SELECT value FROM json_each(?3))) = json_array_length(?3) THEN '1' ELSE 'someone is gone' END)",
      libraryId, JSON.stringify(ids),
    );
  }

  /** Runs a batch about these people; false, and nothing done, when one of them was merged away or deleted meanwhile. */
  private async ifThere(libraryId: string, ids: string[], statements: D1PreparedStatement[]): Promise<boolean> {
    try {
      await this.db.batch([this.thereStatement(libraryId, ids), ...statements]);
      return true;
    } catch (err) {
      if ((await this.peopleById(ids)).length === ids.length) throw err;
      return false;
    }
  }

  /** Records a change of people or faces, by id. */
  private tick(libraryId: string, entity: "person" | "face", ids: string[], op: "upsert" | "delete", now: number): D1PreparedStatement {
    return this.bind(`REPLACE INTO photos_people_change ${TICK} SELECT ?1, ?2, ?3, value, ?4, ?5 FROM json_each(?6)`, libraryId, entity, op, now, JSON.stringify(ids));
  }

  /**
   * Records that people with any of these faces may have changed for someone:
   * whether a person is there depends on which photos they are in. Before the
   * faces move or go.
   */
  private tickPeople(faces: string, now: number, ...params: (string | number)[]): D1PreparedStatement {
    return this.bind(
      `REPLACE INTO photos_people_change ${TICK} SELECT DISTINCT ?1, p.library_id, 'person', p.id, 'upsert', ?2 FROM photos_face f JOIN photos_person p ON p.id = f.person_id AND p.tenant_id = ?1 WHERE f.tenant_id = ?1 AND ${faces}`,
      now, ...params,
    );
  }

  /**
   * After faces moved or went: a person whose cover is no longer theirs gets
   * another, and one left without any face goes. A person made by hand who
   * never had a face stays.
   */
  private tidyStatements(libraryId: string, now: number): D1PreparedStatement[] {
    const lost = `p.tenant_id = ?1 AND p.library_id = ?2 AND p.cover_face_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM photos_face f WHERE f.id = p.cover_face_id AND f.person_id = p.id)`;
    const none = "NOT EXISTS (SELECT 1 FROM photos_face f WHERE f.tenant_id = ?1 AND f.person_id = p.id)";
    return [
      this.bind(`REPLACE INTO photos_people_change ${TICK} SELECT ?1, ?2, 'person', p.id, CASE WHEN ${none} THEN 'delete' ELSE 'upsert' END, ?3 FROM photos_person p WHERE ${lost}`, libraryId, now),
      this.bind(`DELETE FROM photos_person AS p WHERE ${lost} AND ${none}`, libraryId),
      this.bind(
        `UPDATE photos_person AS p SET updated_at = ?3, cover_face_id = (SELECT f.id FROM photos_face f WHERE f.tenant_id = ?1 AND f.person_id = p.id ORDER BY f.score * (f.x2 - f.x1) DESC LIMIT 1) WHERE ${lost}`,
        libraryId,
        now,
      ),
    ];
  }

  // ── clustering (PeopleIndex) ──────────────────────────────────────────────

  /** Faces added after `seq`, to be held in memory. */
  async facesAfter(libraryId: string, seq: number, limit: number): Promise<WaitingFace[]> {
    return (await this.bind("SELECT seq, model_id, embedding FROM photos_face WHERE tenant_id = ?1 AND library_id = ?2 AND seq > ?3 ORDER BY seq LIMIT ?4", libraryId, seq, limit).all<WaitingFace>()).results;
  }

  async waiting(libraryId: string, limit: number): Promise<WaitingFace[]> {
    return (await this.bind("SELECT seq, model_id, embedding FROM photos_face WHERE tenant_id = ?1 AND library_id = ?2 AND placed = 0 ORDER BY seq LIMIT ?3", libraryId, limit).all<WaitingFace>()).results;
  }

  async waitingCount(libraryId: string): Promise<number> {
    return (await this.bind("SELECT count(*) AS n FROM photos_face WHERE tenant_id = ?1 AND library_id = ?2 AND placed = 0", libraryId).first<{ n: number }>())?.n ?? 0;
  }

  /** Whose each face is now, by seq. A person who is not there is nobody. */
  async owners(libraryId: string, after: number, limit: number): Promise<{ seq: number; person_id: string | null; by_user: number; q: number }[]> {
    const res = await this.bind(
      `SELECT f.seq, p.id AS person_id, f.by_user, f.score * (f.x2 - f.x1) * (f.y2 - f.y1) AS q FROM photos_face f LEFT JOIN photos_person p ON p.id = f.person_id AND p.tenant_id = ?1
       WHERE f.tenant_id = ?1 AND f.library_id = ?2 AND f.seq > ?3 ORDER BY f.seq LIMIT ?4`,
      libraryId, after, limit,
    ).all<{ seq: number; person_id: string | null; by_user: number; q: number }>();
    return res.results;
  }

  /**
   * Keeps what one round of clustering decided. A face someone decided about
   * meanwhile is left alone, and so is one whose person was merged away: it
   * stays waiting for the next round.
   */
  async place(libraryId: string, v: { seen: number[]; created: { id: string; cover: number }[]; moved: { seq: number; personId: string }[]; again: number[] }, now: number): Promise<void> {
    const moved = JSON.stringify(v.moved.map((m) => [m.seq, m.personId]));
    const mine = "tenant_id = ?1 AND library_id = ?2";
    const statements = [this.bind(`UPDATE photos_face SET placed = 1 WHERE ${mine} AND seq IN (SELECT value FROM json_each(?3))`, libraryId, JSON.stringify(v.seen))];
    if (v.created.length) {
      statements.push(
        this.bind(
          `INSERT INTO photos_person (tenant_id, library_id, id, cover_face_id, created_at, updated_at)
           SELECT ?1, ?2, c.value ->> 0, f.id, ?4, ?4 FROM json_each(?3) c JOIN photos_face f ON f.seq = c.value ->> 1 AND f.tenant_id = ?1 AND f.library_id = ?2 AND f.person_id IS NULL AND f.by_user = 0`,
          libraryId, JSON.stringify(v.created.map((c) => [c.id, c.cover])), now,
        ),
        this.tick(libraryId, "person", v.created.map((c) => c.id), "upsert", now),
      );
    }
    if (v.moved.length) {
      const free = `${mine} AND person_id IS NULL AND by_user = 0`;
      const to = "(SELECT p.id FROM json_each(?3) m JOIN photos_person p ON p.id = m.value ->> 1 AND p.tenant_id = ?1 WHERE m.value ->> 0 = photos_face.seq)";
      statements.push(
        this.bind(`UPDATE photos_face SET placed = 0 WHERE ${free} AND seq IN (SELECT value ->> 0 FROM json_each(?3)) AND ${to} IS NULL`, libraryId, moved),
        this.bind(`UPDATE photos_face SET person_id = ${to} WHERE ${free} AND seq IN (SELECT value ->> 0 FROM json_each(?3)) AND ${to} IS NOT NULL`, libraryId, moved),
        this.bind(
          `REPLACE INTO photos_people_change ${TICK} SELECT ?1, ?2, 'face', f.id, 'upsert', ?4 FROM photos_face f WHERE f.tenant_id = ?1 AND f.library_id = ?2 AND f.seq IN (SELECT value ->> 0 FROM json_each(?3))`,
          libraryId, moved, now,
        ),
        this.tickPeople("f.seq IN (SELECT value ->> 0 FROM json_each(?3))", now, moved),
        this.bind(`UPDATE photos_face SET placed = 0 WHERE ${mine} AND seq IN (SELECT value FROM json_each(?3))`, libraryId, JSON.stringify(v.again)),
      );
    }
    // A person whose cover was taken in the meantime never came to be.
    statements.push(
      this.bind(
        `REPLACE INTO photos_people_change ${TICK} SELECT ?1, ?2, 'person', value ->> 0, 'delete', ?4 FROM json_each(?3) c WHERE NOT EXISTS (SELECT 1 FROM photos_person p WHERE p.id = c.value ->> 0)`,
        libraryId, JSON.stringify(v.created.map((c) => [c.id])), now,
      ),
    );
    await this.db.batch(statements);
  }

  // ── reading ───────────────────────────────────────────────────────────────

  /** People who are there for the one asking, with how many photos of them can be shown; `me` is the parameter that says who asks. */
  private counted(me: string): string {
    return `SELECT p.*, (SELECT c.id FROM photos_face c WHERE c.id = p.cover_face_id AND ${there("c", me)}) AS shown_cover,
      count(DISTINCT a.id) AS n FROM photos_person p
    LEFT JOIN photos_face f ON f.tenant_id = p.tenant_id AND f.person_id = p.id
    LEFT JOIN photos_asset a ON a.id = f.asset_id AND a.tenant_id = p.tenant_id AND ${SHOWABLE}
    WHERE p.tenant_id = ?1 AND ${known("p", me)}`;
  }

  /** People with at least `least` photos to show (one), or a name: favourites first, then named, then by how many photos. */
  async people(libraryId: string, opts: { hidden: boolean; limit: number; offset: number; name?: string; least?: number }): Promise<PersonRow[]> {
    const res = await this.bind(
      `${this.counted("?7")} AND p.library_id = ?2 AND (?3 = 1 OR p.hidden = 0) AND (?6 IS NULL OR instr(p.name_key, ?6) > 0)
       GROUP BY p.id HAVING n >= ?8 OR p.name <> ''
       ORDER BY p.hidden, p.favourite DESC, p.name <> '' DESC, n DESC, p.name_key, p.id LIMIT ?4 OFFSET ?5`,
      libraryId, opts.hidden ? 1 : 0, opts.limit, opts.offset, opts.name ? plain(opts.name) : null, this.ctx.actorId, opts.least ?? 1,
    ).all<PersonRow>();
    return res.results;
  }

  async counts(libraryId: string, least = 1): Promise<{ total: number; hidden: number }> {
    const row = await this.bind(
      `SELECT count(*) AS total, coalesce(sum(hidden), 0) AS hidden FROM (${this.counted("?3")} AND p.library_id = ?2 GROUP BY p.id HAVING n >= ?4 OR p.name <> '')`,
      libraryId, this.ctx.actorId, least,
    ).first<{ total: number; hidden: number }>();
    return row ?? { total: 0, hidden: 0 };
  }

  async person(id: string): Promise<PersonRow | null> {
    return this.bind(`${this.counted("?3")} AND p.id = ?2 GROUP BY p.id`, id, this.ctx.actorId).first<PersonRow>();
  }

  async peopleById(ids: string[]): Promise<PersonRow[]> {
    return (await this.bind(`${this.counted("?3")} AND p.id IN (SELECT value FROM json_each(?2)) GROUP BY p.id`, JSON.stringify(ids), this.ctx.actorId).all<PersonRow>()).results;
  }

  /** Their photos, newest first. */
  async assetsOf(personId: string, opts: { limit: number; before?: { takenAt: number; id: string } | null }): Promise<{ id: string; taken_at: number }[]> {
    const res = await this.bind(
      `SELECT a.id, a.taken_at FROM photos_asset a WHERE a.tenant_id = ?1 AND ${SHOWABLE}
         AND a.id IN (SELECT asset_id FROM photos_face WHERE tenant_id = ?1 AND person_id = ?2)
         AND (?3 IS NULL OR a.taken_at < ?3 OR (a.taken_at = ?3 AND a.id < ?4))
       ORDER BY a.taken_at DESC, a.id DESC LIMIT ?5`,
      personId, opts.before?.takenAt ?? null, opts.before?.id ?? null, opts.limit,
    ).all<{ id: string; taken_at: number }>();
    return res.results;
  }

  /** The face to show for a person: their cover if its photo can be shown, else their clearest that can. */
  async coverOf(personId: string): Promise<FaceRow | null> {
    return this.bind(
      `SELECT ${FACE.split(", ").map((c) => `f.${c}`).join(", ")} FROM photos_face f
       JOIN photos_person p ON p.id = f.person_id AND p.tenant_id = ?1
       JOIN photos_asset a ON a.id = f.asset_id AND a.tenant_id = ?1 AND ${SHOWABLE}
       WHERE f.tenant_id = ?1 AND f.person_id = ?2 ORDER BY f.id = p.cover_face_id DESC, f.score * (f.x2 - f.x1) DESC LIMIT 1`,
      personId,
    ).first<FaceRow>();
  }

  async facesOf(assetId: string): Promise<FaceRow[]> {
    return (await this.bind(`SELECT ${FACE} FROM photos_face WHERE tenant_id = ?1 AND asset_id = ?2 ORDER BY x1`, assetId).all<FaceRow>()).results;
  }

  /** Those of these faces the person asking may know of. */
  async facesById(ids: string[]): Promise<FaceRow[]> {
    return (await this.bind(`SELECT ${FACE} FROM photos_face WHERE tenant_id = ?1 AND id IN (SELECT value FROM json_each(?2)) AND ${there("photos_face", "?3")}`, JSON.stringify(ids), this.ctx.actorId).all<FaceRow>()).results;
  }

  async face(id: string): Promise<(FaceRow & { library_id: string }) | null> {
    return this.bind(`SELECT ${FACE}, library_id FROM photos_face WHERE tenant_id = ?1 AND id = ?2 AND ${there("photos_face", "?3")}`, id, this.ctx.actorId).first<FaceRow & { library_id: string }>();
  }

  /**
   * For when photos are locked away or brought back, in the same batch: their
   * faces, and everyone with one, are news again to all who follow. What each
   * then reads depends on whether the photo is theirs.
   */
  lockingStatements(assetIds: string[], now: number): D1PreparedStatement[] {
    const ids = JSON.stringify(assetIds);
    return [
      this.bind(`REPLACE INTO photos_people_change ${TICK} SELECT ?1, library_id, 'face', id, 'upsert', ?3 FROM photos_face WHERE tenant_id = ?1 AND asset_id IN (SELECT value FROM json_each(?2))`, ids, now),
      this.tickPeople("f.asset_id IN (SELECT value FROM json_each(?3))", now, ids),
    ];
  }

  /** Drops the faces in these photos, for the batch that deletes them for good, and the people who were in no other. */
  forgetStatements(assets: { id: string; library_id: string }[], now: number): D1PreparedStatement[] {
    const ids = JSON.stringify(assets.map((a) => a.id));
    const which = "tenant_id = ?1 AND asset_id IN (SELECT value FROM json_each(?2))";
    return [
      this.tickPeople("f.asset_id IN (SELECT value FROM json_each(?3))", now, ids),
      this.bind(`REPLACE INTO photos_people_change ${TICK} SELECT ?1, library_id, 'face', id, 'delete', ?3 FROM photos_face WHERE ${which}`, ids, now),
      this.bind(`DELETE FROM photos_face WHERE ${which}`, ids),
      ...[...new Set(assets.map((a) => a.library_id))].flatMap((l) => this.tidyStatements(l, now)),
    ];
  }

  /** Changes to one kind of thing after `after`, in order. */
  async changes(libraryId: string, entity: "person" | "face", after: number, limit: number): Promise<{ seq: number; entity_id: string; op: "upsert" | "delete" }[]> {
    const res = await this.bind(
      "SELECT seq, entity_id, op FROM photos_people_change WHERE tenant_id = ?1 AND library_id = ?2 AND seq > ?3 AND entity = ?4 ORDER BY seq LIMIT ?5",
      libraryId, after, entity, limit,
    ).all<{ seq: number; entity_id: string; op: "upsert" | "delete" }>();
    return res.results;
  }

  // ── what a person decides ─────────────────────────────────────────────────

  async create(libraryId: string, v: { name: string; birthDate: string | null; hidden: boolean; favourite: boolean; color: string | null }, now: number): Promise<string> {
    const id = newId("per", now);
    await this.db.batch([
      this.bind(
        "INSERT INTO photos_person (tenant_id, library_id, id, name, birth_date, hidden, favourite, color, created_at, updated_at, name_key) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9, ?10)",
        libraryId, id, v.name, v.birthDate, v.hidden ? 1 : 0, v.favourite ? 1 : 0, v.color, now, plain(v.name),
      ),
      this.tick(libraryId, "person", [id], "upsert", now),
    ]);
    return id;
  }

  async update(p: { id: string; library_id: string }, patch: Partial<Record<"name" | "birth_date" | "hidden" | "favourite" | "color" | "cover_face_id", string | number | null>>, now: number): Promise<void> {
    if (Object.keys(patch).length === 0) return;
    const set: Record<string, string | number | null | undefined> = { ...patch, ...(patch.name === undefined ? {} : { name_key: plain(String(patch.name)) }) };
    const keys = Object.keys(set);
    await this.db.batch([
      this.bind(`UPDATE photos_person SET updated_at = ?3, ${keys.map((k, i) => `${k} = ?${i + 4}`).join(", ")} WHERE tenant_id = ?1 AND id = ?2`, p.id, now, ...keys.map((k) => set[k] ?? null)),
      this.tick(p.library_id, "person", [p.id], "upsert", now),
    ]);
  }

  /** Gives faces to a person, or to nobody, for good: clustering leaves them there. False when that person is gone. */
  async assign(libraryId: string, faceIds: string[], personId: string | null, now: number): Promise<boolean> {
    const ids = JSON.stringify(faceIds);
    return this.ifThere(libraryId, personId ? [personId] : [], [
      this.tickPeople("f.id IN (SELECT value FROM json_each(?3))", now, ids),
      this.bind("UPDATE photos_face SET person_id = ?4, by_user = 1, placed = 1 WHERE tenant_id = ?1 AND library_id = ?2 AND id IN (SELECT value FROM json_each(?3))", libraryId, ids, personId),
      this.tick(libraryId, "face", faceIds, "upsert", now),
      ...(personId
        ? [
            this.bind(
              "UPDATE photos_person SET cover_face_id = (SELECT id FROM photos_face WHERE tenant_id = ?1 AND person_id = ?2 LIMIT 1), updated_at = ?3 WHERE tenant_id = ?1 AND id = ?2 AND cover_face_id IS NULL",
              personId, now,
            ),
            this.tick(libraryId, "person", [personId], "upsert", now),
          ]
        : []),
      ...this.tidyStatements(libraryId, now),
    ]);
  }

  /** Moves everything of `from` to `to`. A name or birthday `to` lacks is taken over. False when one of them is gone. */
  async merge(to: PersonRow, from: PersonRow[], now: number): Promise<boolean> {
    const ids = JSON.stringify(from.map((p) => p.id));
    const named = from.find((p) => p.name);
    const born = from.find((p) => p.birth_date);
    return this.ifThere(to.library_id, [to.id, ...from.map((p) => p.id)], [
      this.bind(
        `REPLACE INTO photos_people_change ${TICK} SELECT ?1, ?2, 'face', id, 'upsert', ?4 FROM photos_face WHERE tenant_id = ?1 AND person_id IN (SELECT value FROM json_each(?3))`,
        to.library_id, ids, now,
      ),
      this.bind("UPDATE photos_face SET person_id = ?2 WHERE tenant_id = ?1 AND library_id = ?4 AND person_id IN (SELECT value FROM json_each(?3))", to.id, ids, to.library_id),
      this.bind("DELETE FROM photos_person WHERE tenant_id = ?1 AND id IN (SELECT value FROM json_each(?2))", ids),
      this.tick(to.library_id, "person", from.map((p) => p.id), "delete", now),
      this.bind(
        "UPDATE photos_person SET name_key = CASE WHEN name = '' THEN ?7 ELSE name_key END, name = CASE WHEN name = '' THEN ?3 ELSE name END, birth_date = coalesce(birth_date, ?4), cover_face_id = coalesce(cover_face_id, ?5), updated_at = ?6 WHERE tenant_id = ?1 AND id = ?2",
        to.id, named?.name ?? "", born?.birth_date ?? null, from.find((p) => p.cover_face_id)?.cover_face_id ?? null, now, plain(named?.name ?? ""),
      ),
      this.tick(to.library_id, "person", [to.id], "upsert", now),
    ]);
  }

  /** Forgets a person. Their faces are nobody's, and are not grouped again. */
  async remove(p: { id: string; library_id: string }, now: number): Promise<void> {
    await this.db.batch([
      this.bind(`REPLACE INTO photos_people_change ${TICK} SELECT ?1, ?2, 'face', id, 'upsert', ?4 FROM photos_face WHERE tenant_id = ?1 AND person_id = ?3`, p.library_id, p.id, now),
      this.bind("UPDATE photos_face SET person_id = NULL, by_user = 1, placed = 1 WHERE tenant_id = ?1 AND person_id = ?2", p.id),
      this.bind("DELETE FROM photos_person WHERE tenant_id = ?1 AND id = ?2", p.id),
      this.tick(p.library_id, "person", [p.id], "delete", now),
    ]);
  }

  // ── results by model, and what is left of deleted photos ──────────────────

  /** By model: the photos it looked at, or that still have faces of its. */
  async models(libraryId: string): Promise<{ model_id: string; n: number; latest: number }[]> {
    const res = await this.bind(
      `SELECT model_id, count(DISTINCT asset_id) AS n, max(at) AS latest FROM (${DONE}) GROUP BY model_id ORDER BY model_id`,
      libraryId,
    ).all<{ model_id: string; n: number; latest: number }>();
    return res.results;
  }

  /** Deletes the faces one model found, the people nobody is left of, and the record that it did them. Returns the photos it had done. */
  async deleteModel(libraryId: string, modelId: string, now: number): Promise<number> {
    const which = "tenant_id = ?1 AND library_id = ?2 AND model_id = ?3";
    const [had] = await this.db.batch<{ n: number }>([
      this.bind(`SELECT count(DISTINCT asset_id) AS n FROM (${DONE}) WHERE model_id = ?3`, libraryId, modelId),
      this.bind(`DELETE FROM photos_ai_job WHERE ${which} AND task = 'faces' AND state = 'done'`, libraryId, modelId),
      this.tickPeople("f.library_id = ?3 AND f.model_id = ?4", now, libraryId, modelId),
      this.bind(`REPLACE INTO photos_people_change ${TICK} SELECT ?1, ?2, 'face', id, 'delete', ?4 FROM photos_face WHERE ${which}`, libraryId, modelId, now),
      this.bind(`DELETE FROM photos_face WHERE ${which}`, libraryId, modelId),
      ...this.tidyStatements(libraryId, now),
    ]);
    return had!.results[0]?.n ?? 0;
  }

  /** Libraries with any face or person. */
  async libraries(): Promise<string[]> {
    const res = await this.bind("SELECT library_id FROM photos_face WHERE tenant_id = ?1 UNION SELECT library_id FROM photos_person WHERE tenant_id = ?1").all<{ library_id: string }>();
    return res.results.map((x) => x.library_id);
  }

  async sweep(libraryId: string, now: number): Promise<void> {
    const gone = "tenant_id = ?1 AND library_id = ?2 AND NOT EXISTS (SELECT 1 FROM photos_asset a WHERE a.id = photos_face.asset_id)";
    await this.db.batch([
      this.bind(`REPLACE INTO photos_people_change ${TICK} SELECT ?1, ?2, 'face', id, 'delete', ?3 FROM photos_face WHERE ${gone}`, libraryId, now),
      this.bind(`DELETE FROM photos_face WHERE ${gone}`, libraryId),
      ...this.tidyStatements(libraryId, now),
    ]);
  }
}

export function aiPeople(env: ShardEnv, ctx: TenantContext): AiPeople {
  return new AiPeople(indexDb(env, ctx.shardId), ctx);
}
