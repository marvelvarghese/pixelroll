// The photos behind a grid, read as they come into view. No React.

import type { PhotoAsset, TimelineBucket } from "@saas/contracts/photos";
import type { GridPlace, GridSection } from "./grid-layout";
import { bucketLabel } from "./photos";

export interface Page {
  data: PhotoAsset[];
  meta: { cursor?: string | null };
}

export interface PhotoSource {
  /** Told of every change; `version` differs after each. */
  subscribe(fn: () => void): () => void;
  version(): number;
  status(): "loading" | "ready" | "error";
  /** Why the list itself could not be read. */
  error(): unknown;
  sections(): GridSection[];
  /** There are more than `sections` counts. */
  more(): boolean;
  at(place: GridPlace): PhotoAsset | undefined;
  /** Those read so far. */
  all(): readonly PhotoAsset[];
  /** What is on the screen, each time that changes. Only this is read. */
  look(seen: { section: number; to: number; from?: number }[]): void;
  /** Reads a section at least that far. `from`: what is before it is not needed. */
  ensure(section: number, to: number, from?: number): Promise<void>;
  /** A section that could not be read, or the part of it that holds this photo. */
  broken(section: number, index?: number): boolean;
  retry(): void;
  /** Where a photo is, among those read. */
  find(assetId: string): GridPlace | null;
  /** Reads on to where a photo should be. */
  locate(asset: PhotoAsset): Promise<GridPlace | null>;
  /** Photos that changed. Those `keep` says no to leave the list. */
  patch(changed: PhotoAsset[]): void;
  remove(ids: string[]): void;
  /** Reads everything again; what is shown stays until its place is taken. */
  reload(): Promise<void>;
}

abstract class Base {
  private readonly listeners = new Set<() => void>();
  private n = 0;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  version = () => this.n;
  protected changed(): void {
    this.n++;
    for (const fn of this.listeners) fn();
  }
}

interface Month {
  bucket: string;
  count: number;
  assets: PhotoAsset[];
  /** Null once all of it is read. */
  cursor: string | null | undefined;
  /** The photos are from before the last reload; these take their place. */
  fresh: PhotoAsset[] | null;
  reading: Promise<void> | null;
  failed: boolean;
}

/**
 * A month as it is shown while it is read again: what was read since the
 * reload, and after it the older ones from before that it has not come to yet.
 */
function asShown(m: Month, oldestFirst: boolean): PhotoAsset[] {
  if (!m.fresh?.length) return m.assets.length > m.count ? m.assets.slice(0, m.count) : m.assets;
  const have = new Set(m.fresh.map((a) => a.id));
  const end = m.fresh.at(-1)!.takenAt;
  return [...m.fresh, ...m.assets.filter((a) => (oldestFirst ? a.takenAt >= end : a.takenAt <= end) && !have.has(a.id))].slice(0, m.count);
}

/** A timeline: how many photos each month has first, and a month's photos when they are looked at. */
export class MonthSource extends Base implements PhotoSource {
  private months: Month[] = [];
  private state: "loading" | "ready" | "error" = "loading";
  private problem: unknown = null;
  private seen: { bucket: string; to: number }[] = [];
  private labels: GridSection[] = [];
  private shown: PhotoAsset[][] = [];
  private run = 0;

  constructor(private readonly o: { buckets: () => Promise<TimelineBucket[]>; page: (bucket: string, cursor?: string) => Promise<Page>; keep?: (a: PhotoAsset) => boolean; /** The months turned round; `page` has to give the oldest first too. */ oldestFirst?: boolean }) {
    super();
    void this.reload();
  }

  status = () => this.state;
  error = () => this.problem;
  more = () => false;
  sections = () => this.labels;
  at = (p: GridPlace) => this.shown[p.section]?.[p.index];
  all = () => this.shown.flat();
  broken = (section: number) => this.months[section]?.failed ?? false;

  protected override changed(): void {
    this.shown = this.months.map((m) => asShown(m, this.o.oldestFirst ?? false));
    this.labels = this.months.map((m) => ({ id: m.bucket, label: bucketLabel(m.bucket), count: m.count }));
    super.changed();
  }

  async reload(): Promise<void> {
    const run = ++this.run;
    try {
      const buckets = await this.o.buckets();
      if (run !== this.run) return;
      if (this.o.oldestFirst) buckets.reverse();
      const old = new Map(this.months.map((m) => [m.bucket, m]));
      this.months = buckets.map((b) => {
        const was = old.get(b.bucket);
        return { bucket: b.bucket, count: b.count, assets: was?.fresh ? was.assets.concat(was.fresh.filter((a) => !was.assets.some((x) => x.id === a.id))) : (was?.assets ?? []), cursor: undefined, fresh: was?.assets.length ? [] : null, reading: null, failed: false };
      });
      this.state = "ready";
      this.problem = null;
    } catch (e) {
      if (run !== this.run) return;
      this.problem = e;
      if (this.state !== "ready") this.state = "error";
    }
    this.changed();
    this.pump();
  }

  retry(): void {
    if (this.state === "error") {
      this.state = "loading";
      this.changed();
      void this.reload();
      return;
    }
    for (const m of this.months) m.failed = false;
    this.changed();
    this.pump();
  }

  look(seen: { section: number; to: number }[]): void {
    this.seen = seen.flatMap((s) => (this.months[s.section] ? [{ bucket: this.months[s.section]!.bucket, to: s.to }] : []));
    this.pump();
  }

  /** How much of a month is as it is now. */
  private have = (m: Month) => (m.fresh ?? m.assets).length;
  private pump(): void {
    for (const s of this.seen) {
      const m = this.months.find((x) => x.bucket === s.bucket);
      if (m && !m.failed && !m.reading && m.cursor !== null && this.have(m) < s.to) void this.read(m).then(() => this.pump());
    }
  }

  private read(m: Month): Promise<void> {
    m.reading ??= (async () => {
      try {
        const page = await this.o.page(m.bucket, m.cursor ?? undefined);
        m.cursor = page.meta.cursor ?? null;
        const before = m.fresh ?? m.assets;
        const have = new Set(before.map((a) => a.id));
        const now = [...before, ...page.data.filter((a) => !have.has(a.id))];
        if (!m.fresh || m.cursor === null || now.length >= Math.min(m.assets.length, m.count)) {
          m.assets = now;
          m.fresh = null;
        } else m.fresh = now;
        // What was read is right, if a photo came or went since they were counted.
        if (m.cursor === null) m.count = m.assets.length;
        else m.count = Math.max(m.count, this.have(m));
      } catch {
        m.failed = true;
      }
      m.reading = null;
      if (this.months.includes(m)) this.changed();
    })();
    return m.reading;
  }

  async ensure(section: number, to: number): Promise<void> {
    const bucket = this.months[section]?.bucket;
    for (;;) {
      const m = this.months.find((x) => x.bucket === bucket);
      if (!m || m.cursor === null || this.have(m) >= Math.min(to, m.count)) return;
      await this.read(m);
      if (m.failed) throw new Error("could not read a month");
    }
  }

  find(assetId: string): GridPlace | null {
    for (const [section, assets] of this.shown.entries()) {
      const index = assets.findIndex((a) => a.id === assetId);
      if (index >= 0) return { section, index };
    }
    return null;
  }

  async locate(asset: PhotoAsset): Promise<GridPlace | null> {
    const at = () => this.months.findIndex((m) => m.bucket === asset.takenAt.slice(0, 7));
    for (let to = 1; ; to = (this.months[at()] ? this.have(this.months[at()]!) : 0) + 1) {
      const place = this.find(asset.id);
      const m = this.months[at()];
      if (place || !m || this.have(m) >= m.count) return place;
      try {
        await this.ensure(at(), to);
      } catch {
        return null;
      }
    }
  }

  patch(changed: PhotoAsset[]): void {
    const now = new Map(changed.map((a) => [a.id, a]));
    const gone = changed.filter((a) => this.o.keep && !this.o.keep(a)).map((a) => a.id);
    for (const m of this.months) {
      // One whose date changed belongs to another month; it shows there once that is read again.
      const left = m.assets.filter((a) => (now.get(a.id) ?? a).takenAt.slice(0, 7) === a.takenAt.slice(0, 7));
      m.count = Math.max(0, m.count - (m.assets.length - left.length));
      m.assets = left.map((a) => now.get(a.id) ?? a);
      if (m.fresh) m.fresh = m.fresh.map((a) => now.get(a.id) ?? a);
    }
    if (gone.length) this.remove(gone);
    else this.changed();
  }

  remove(ids: string[]): void {
    const gone = new Set(ids);
    for (const m of this.months) {
      const left = m.assets.filter((a) => !gone.has(a.id));
      m.count = Math.max(0, m.count - (m.assets.length - left.length));
      m.assets = left;
      if (m.fresh) m.fresh = m.fresh.filter((a) => !gone.has(a.id));
    }
    this.months = this.months.filter((m) => m.count > 0);
    this.changed();
    this.pump();
  }
}

/** A list read from its start, a page at a time: an album, what a search found, the trash. */
export class ListSource extends Base implements PhotoSource {
  private assets: PhotoAsset[] = [];
  private cursor: string | null | undefined = undefined;
  private state: "loading" | "ready" | "error" = "loading";
  private problem: unknown = null;
  private failed = false;
  private reading: Promise<void> | null = null;
  private shown: { sections: GridSection[]; starts: number[] } = { sections: [], starts: [] };
  private run = 0;

  constructor(private readonly o: { page: (cursor?: string) => Promise<Page>; byMonth?: boolean; keep?: (a: PhotoAsset) => boolean }) {
    super();
    void this.read();
  }

  status = () => this.state;
  error = () => this.problem;
  more = () => this.cursor !== null;
  sections = () => this.shown.sections;
  all = () => this.assets;
  at = (p: GridPlace) => this.assets[(this.shown.starts[p.section] ?? 0) + p.index];
  broken = (_section: number) => this.failed;

  protected override changed(): void {
    const sections: GridSection[] = [];
    const starts: number[] = [];
    if (this.o.byMonth) {
      this.assets.forEach((a, i) => {
        const bucket = a.takenAt.slice(0, 7);
        if (sections.at(-1)?.id !== bucket) {
          sections.push({ id: bucket, label: bucketLabel(bucket), count: 0 });
          starts.push(i);
        }
        sections.at(-1)!.count++;
      });
    } else if (this.assets.length) {
      sections.push({ id: "all", label: null, count: this.assets.length });
      starts.push(0);
    }
    this.shown = { sections, starts };
    super.changed();
  }

  private read(): Promise<void> {
    const run = this.run;
    this.reading ??= (async () => {
      try {
        const page = await this.o.page(this.cursor ?? undefined);
        if (run !== this.run) return;
        const have = new Set(this.assets.map((a) => a.id));
        this.assets = [...this.assets, ...page.data.filter((a) => !have.has(a.id))];
        this.cursor = page.meta.cursor ?? null;
        this.state = "ready";
        this.problem = null;
        this.failed = false;
      } catch (e) {
        if (run !== this.run) return;
        if (this.state === "ready") this.failed = true;
        else {
          this.state = "error";
          this.problem = e;
        }
      }
      this.reading = null;
      this.changed();
    })();
    return this.reading;
  }

  retry(): void {
    this.failed = false;
    if (this.state === "error") this.state = "loading";
    this.changed();
    void this.read();
  }

  look(seen: { section: number; to: number }[]): void {
    const end = Math.max(0, ...seen.map((s) => (this.shown.starts[s.section] ?? 0) + s.to));
    if (this.more() && !this.failed && !this.reading && this.state === "ready" && end > this.assets.length - 60) void this.read();
  }

  async ensure(section: number, to: number): Promise<void> {
    const end = () => (this.shown.starts[section] ?? 0) + to;
    while (this.more() && this.assets.length < end()) {
      await this.read();
      if (this.failed || this.state === "error") throw new Error("could not read the list");
    }
  }

  find(assetId: string): GridPlace | null {
    const i = this.assets.findIndex((a) => a.id === assetId);
    if (i < 0) return null;
    let section = 0;
    while (section + 1 < this.shown.starts.length && this.shown.starts[section + 1]! <= i) section++;
    return { section, index: i - this.shown.starts[section]! };
  }

  async locate(asset: PhotoAsset): Promise<GridPlace | null> {
    if (this.state === "loading") await this.read();
    return this.find(asset.id);
  }

  patch(changed: PhotoAsset[]): void {
    const now = new Map(changed.map((a) => [a.id, a]));
    this.assets = this.assets.map((a) => now.get(a.id) ?? a).filter((a) => !now.has(a.id) || !this.o.keep || this.o.keep(a));
    this.changed();
  }

  remove(ids: string[]): void {
    const gone = new Set(ids);
    this.assets = this.assets.filter((a) => !gone.has(a.id));
    this.changed();
  }

  async reload(): Promise<void> {
    const run = ++this.run;
    this.reading = null;
    try {
      // As far as was read before, so that the page does not jump.
      const now: PhotoAsset[] = [];
      let cursor: string | null | undefined;
      do {
        const page = await this.o.page(cursor ?? undefined);
        if (run !== this.run) return;
        now.push(...page.data);
        cursor = page.meta.cursor ?? null;
      } while (cursor && now.length < this.assets.length);
      this.assets = now;
      this.cursor = cursor;
      this.state = "ready";
      this.problem = null;
      this.failed = false;
    } catch (e) {
      if (run !== this.run) return;
      this.problem = e;
      if (this.state !== "ready") this.state = "error";
    }
    this.changed();
  }
}

/**
 * The months of another source as one wall, as on the phones: each photo
 * follows the one before, and no line ends early because a month does.
 */
export class JoinedSource implements PhotoSource {
  private seen: { of: number; starts: number[]; sections: GridSection[] } = { of: -1, starts: [], sections: [] };

  constructor(readonly months: PhotoSource) {}

  private now() {
    if (this.seen.of !== this.months.version()) {
      const starts: number[] = [];
      let count = 0;
      for (const s of this.months.sections()) {
        starts.push(count);
        count += s.count;
      }
      this.seen = { of: this.months.version(), starts, sections: count ? [{ id: "all", label: null, count }] : [] };
    }
    return this.seen;
  }
  /** Which month a photo is in, and which of it. */
  within(index: number): GridPlace {
    const { starts } = this.now();
    let [low, high] = [0, starts.length - 1];
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (starts[mid]! <= index) low = mid;
      else high = mid - 1;
    }
    return { section: low, index: index - (starts[low] ?? 0) };
  }
  /** Where a month's first photo is. */
  startOf = (month: number): number => this.now().starts[month] ?? 0;
  private joined = (p: GridPlace | null): GridPlace | null => p && { section: 0, index: this.startOf(p.section) + p.index };
  /** The parts of months between two photos. */
  private parts(from: number, to: number): { section: number; from: number; to: number }[] {
    const { starts } = this.now();
    const sections = this.months.sections();
    const out = [];
    for (let s = this.within(from).section; s < sections.length && starts[s]! < to; s++) {
      const part = { section: s, from: Math.max(0, from - starts[s]!), to: Math.min(sections[s]!.count, to - starts[s]!) };
      if (part.to > part.from) out.push(part);
    }
    return out;
  }

  subscribe = (fn: () => void) => this.months.subscribe(fn);
  version = () => this.months.version();
  status = () => this.months.status();
  error = () => this.months.error();
  more = () => this.months.more();
  sections = () => this.now().sections;
  at = (p: GridPlace) => (p.section === 0 && p.index >= 0 ? this.months.at(this.within(p.index)) : undefined);
  all = () => this.months.all();
  look = (seen: { section: number; to: number; from?: number }[]) => this.months.look(seen.flatMap((s) => this.parts(s.from ?? 0, s.to)));
  ensure = async (_section: number, to: number, from = 0) => void (await Promise.all(this.parts(from, to).map((p) => this.months.ensure(p.section, p.to, p.from))));
  broken = (_section: number, index?: number) => (index === undefined ? this.months.sections().some((_, i) => this.months.broken(i)) : this.months.broken(this.within(index).section));
  retry = () => this.months.retry();
  find = (assetId: string) => this.joined(this.months.find(assetId));
  locate = async (asset: PhotoAsset) => this.joined(await this.months.locate(asset));
  patch = (changed: PhotoAsset[]) => this.months.patch(changed);
  remove = (ids: string[]) => this.months.remove(ids);
  reload = () => this.months.reload();
}
