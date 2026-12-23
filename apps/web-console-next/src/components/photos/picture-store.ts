// Pictures of photos, read once and kept while there is room. No React.
//
// The API wants the session's token with each request, so an <img> cannot ask
// for a thumbnail itself: it is read here and shown from memory. A timeline
// scrolls past hundreds in a second, so only so many are read at a time, the
// ones asked for last first, and one that left the screen before its turn is
// never read. Told to slow down, all of it waits as long as the API asks.

export interface PictureStore {
  /** Asks for a picture; `ready` gets its address, or null when there is none. Call what it returns when it is no longer shown. */
  want(key: string, load: (signal: AbortSignal) => Promise<Blob>, ready: (url: string | null) => void): () => void;
  /** What is in memory already, for a first render without a flash. */
  peek(key: string): string | undefined;
  /** Forgets everything, as when somebody else signs in. */
  clear(): void;
}

interface Entry {
  url: string | null;
  users: number;
}
interface Job {
  key: string;
  load: (signal: AbortSignal) => Promise<Blob>;
  waiting: Set<(url: string | null) => void>;
  abort: AbortController;
  running: boolean;
}

/** How many seconds the API asked to be left alone for, if that is why it refused. */
const askedToWait = (e: unknown): number | null => {
  const { code, retryAfterSeconds } = (e ?? {}) as { code?: string; retryAfterSeconds?: number | null };
  return code === "rate_limited" ? Math.min(retryAfterSeconds ?? 5, 60) : null;
};

export function pictureStore({ atOnce = 12, keep = 1500, urls = URL as Pick<typeof URL, "createObjectURL" | "revokeObjectURL">, waitFor = askedToWait } = {}): PictureStore {
  const held = new Map<string, Entry>();
  const jobs = new Map<string, Job>();
  const queue: Job[] = [];
  let running = 0;
  let age = 0;
  let resting: ReturnType<typeof setTimeout> | null = null;

  const drop = (key: string, e: Entry) => {
    held.delete(key);
    if (e.url) urls.revokeObjectURL(e.url);
  };
  /** The oldest that nobody is looking at go first. */
  const trim = () => {
    for (const [key, e] of held) {
      if (held.size <= keep) return;
      if (e.users === 0) drop(key, e);
    }
  };
  const next = () => {
    while (!resting && running < atOnce && queue.length) void run(queue.pop()!);
  };
  const run = async (job: Job) => {
    running++;
    job.running = true;
    const mine = age;
    let url: string | null = null;
    let failed = false;
    try {
      const blob = await job.load(job.abort.signal);
      // Somebody else is signed in by now.
      if (mine === age && !job.abort.signal.aborted) url = urls.createObjectURL(blob);
    } catch (e) {
      failed = true;
      const wait = waitFor(e);
      if (wait !== null && mine === age && !job.abort.signal.aborted) {
        running--;
        job.running = false;
        queue.push(job);
        resting ??= setTimeout(() => {
          resting = null;
          next();
        }, wait * 1000);
        return;
      }
    }
    running--;
    if (mine === age) {
      if (jobs.get(job.key) === job) jobs.delete(job.key);
      if (!job.abort.signal.aborted) {
        if (!failed) held.set(job.key, { url, users: job.waiting.size });
        for (const ready of job.waiting) ready(url);
        trim();
      }
    }
    next();
  };

  return {
    peek: (key) => held.get(key)?.url ?? undefined,
    want(key, load, ready) {
      const release = () => {
        const e = held.get(key);
        if (e && e.users > 0) e.users--;
      };
      const have = held.get(key);
      if (have) {
        have.users++;
        // Used now, so among the last to go.
        held.delete(key);
        held.set(key, have);
        ready(have.url);
        return once(release);
      }
      let job = jobs.get(key);
      if (!job) {
        job = { key, load, waiting: new Set(), abort: new AbortController(), running: false };
        jobs.set(key, job);
        queue.push(job);
      }
      job.waiting.add(ready);
      queueMicrotask(next);
      const mine = job;
      return once(() => {
        if (!mine.waiting.delete(ready) || jobs.get(key) !== mine) return release();
        if (mine.waiting.size > 0) return;
        jobs.delete(key);
        if (mine.running) mine.abort.abort();
        else queue.splice(queue.indexOf(mine), 1);
      });
    },
    clear() {
      age++;
      for (const j of jobs.values()) j.abort.abort();
      jobs.clear();
      queue.length = 0;
      for (const [key, e] of [...held]) drop(key, e);
    },
  };
}

function once(fn: () => void): () => void {
  let done = false;
  return () => {
    if (done) return;
    done = true;
    fn();
  };
}
