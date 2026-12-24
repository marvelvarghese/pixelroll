import { DurableObject } from "cloudflare:workers";
import { aiPeople, contextForTenant, newId, type AiPeople } from "@saas/photos-db";
import type { Env } from "../env.js";
import { Faces, MOST_FACES, placeFaces, unpack, type Owner } from "./cluster.js";

// The PeopleIndex Durable Object (ai-integrations design §4, PXI-10): one per
// library, addressed by `<tenant>:<library>`. It holds the library's face
// embeddings in memory, read from the index shard, and its alarm compares the
// faces that wait. Losing it loses nothing: the rows are the truth.

interface Who {
  tenantId: string;
  libraryId: string;
}

const PAGE = 1000;
/** Multiplications per round, a few seconds of work, so that one alarm stays well inside its limit. */
const WORK = 2e9;

export class PeopleIndex extends DurableObject<Env> {
  private byModel = new Map<string, Faces>();
  private upTo = 0;
  /** The faces that waited last time, and how many rounds they have been the same ones. */
  private stuck = { faces: "", rounds: 0 };

  /** Takes in faces added since last time. */
  private async read(people: AiPeople, libraryId: string): Promise<void> {
    for (;;) {
      const page = await people.facesAfter(libraryId, this.upTo, PAGE);
      for (const f of page) {
        const v = unpack(f.embedding);
        let faces = this.byModel.get(f.model_id);
        if (!faces) this.byModel.set(f.model_id, (faces = new Faces(v.length)));
        if (faces.size < MOST_FACES) faces.add(f.seq, v);
        this.upTo = f.seq;
      }
      if (page.length < PAGE) return;
    }
  }

  /** One round. False when nothing waits any more. */
  private async round(who: Who): Promise<boolean> {
    const ctx = await contextForTenant(this.env, who.tenantId, "durable-object:people-index");
    if (!ctx) return false;
    const people = aiPeople(this.env, ctx);
    await this.read(people, who.libraryId);
    const largest = Math.max(1, ...[...this.byModel.values()].map((f) => f.size));
    const waiting = await people.waiting(who.libraryId, Math.min(200, Math.max(10, Math.floor(WORK / (largest * 512)))));
    if (waiting.length === 0) return false;
    const faces = waiting.map((w) => w.seq).join();
    this.stuck = { faces, rounds: faces === this.stuck.faces ? this.stuck.rounds + 1 : 0 };

    const now = new Map<number, Owner>();
    for (let after = 0; ; ) {
      const page = await people.owners(who.libraryId, after, 5000);
      for (const o of page) now.set(o.seq, { person: o.person_id, gone: o.by_user === 1 && o.person_id === null, quality: o.q });
      if (page.length < 5000) break;
      after = page.at(-1)!.seq;
    }
    // Faces that were deleted or found again stay in memory as holes; once
    // they are many, start over without them.
    const held = [...this.byModel.values()].reduce((n, f) => n + f.size, 0);
    if (held > 1000 && held > now.size * 1.5) {
      this.byModel.clear();
      this.upTo = 0;
      return true;
    }
    const all = { seen: waiting.map((w) => w.seq), created: [] as { id: string; cover: number }[], moved: [] as { seq: number; personId: string }[], again: [] as number[] };
    for (const [model, faces] of this.byModel) {
      const mine = waiting.filter((w) => w.model_id === model).map((w) => ({ seq: w.seq, v: unpack(w.embedding) }));
      if (mine.length === 0) continue;
      const owners = faces.seqs.map((s): Owner => now.get(s) ?? { person: null, gone: true, quality: 0 });
      const r = placeFaces(faces, owners, mine, () => newId("per"));
      all.created.push(...r.created);
      all.moved.push(...r.moved);
      all.again.push(...r.again);
    }
    await people.place(who.libraryId, all, Date.now());
    return true;
  }

  async alarm(): Promise<void> {
    const who = await this.ctx.storage.get<Who>("who");
    if (!who) return;
    try {
      // One round an alarm: each has its own allowance of time.
      // The same faces waiting again and again would be a fault of ours: go slowly.
      if (await this.round(who)) await this.ctx.storage.setAlarm(Date.now() + (this.stuck.rounds > 3 ? 60 * 60_000 : 0));
    } catch (err) {
      console.error(JSON.stringify({ at: "ai.people", error: err instanceof Error ? err.name : "unknown" }));
      this.byModel.clear();
      this.upTo = 0;
      await this.ctx.storage.setAlarm(Date.now() + 60_000);
    }
  }

  /** Wakes it for new faces. */
  async fetch(request: Request): Promise<Response> {
    // Its library is gone, and the faces it has in memory with it (account-deleted.ts).
    if (request.method === "DELETE") {
      this.byModel.clear();
      this.upTo = 0;
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.deleteAll();
      return Response.json({ data: { ok: true } });
    }
    const who = (await request.json().catch(() => null)) as Who | null;
    if (!who?.tenantId || !who.libraryId) return Response.json({ error: { code: "invalid", message: "Bad request" } }, { status: 400 });
    await this.ctx.storage.put("who", who);
    // A moment's wait gathers the faces of photos that arrive together.
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + 2000);
    return Response.json({ data: { ok: true } });
  }
}

/** A library that is gone: nothing of it is kept, in memory either. */
export async function forgetPeople(env: Env, tenantId: string, libraryId: string): Promise<void> {
  await env.PEOPLE_INDEX?.get(env.PEOPLE_INDEX.idFromName(`${tenantId}:${libraryId}`)).fetch("https://people-index.internal/", { method: "DELETE" });
}

export async function wakePeople(env: Env, tenantId: string, libraryId: string): Promise<void> {
  if (!env.PEOPLE_INDEX) return;
  const stub = env.PEOPLE_INDEX.get(env.PEOPLE_INDEX.idFromName(`${tenantId}:${libraryId}`));
  await stub.fetch("https://people-index.internal/", { method: "POST", body: JSON.stringify({ tenantId, libraryId }) });
}
