import { AdapterError, S3Adapter } from "@saas/storage-adapters";
import { CustodyError } from "@storage-hub-worker/custody";
import { Governor, initialState, PRIORITY, type Acquired } from "@storage-hub-worker/governor";
import { governed, outcomeOf, runner, type GovernorClient } from "@storage-hub-worker/governed";
import { fakeS3, xmlError } from "../../storage-adapters/src/fakes/s3";

// The governor on a clock of its own: nothing here waits for real time.

const HINT = { requestsPerSecond: 10, concurrency: 6 };
function clock(hint = HINT) {
  let t = 1_000_000;
  const g = new Governor(initialState(hint, t), () => t);
  const pass = (ms: number) => void (t += ms);
  /** One request, start to finish. */
  const one = (outcome: Parameters<Governor["report"]>[1], detail = {}, priority: number = PRIORITY.interactive) => {
    const a = g.acquire(priority);
    if (!a.ok) return a;
    pass(a.waitMs);
    return g.report(a.lease, outcome, detail);
  };
  return { g, pass, one, now: () => t };
}
const lease = (a: Acquired) => (a.ok ? a.lease : null);

describe("rate", () => {
  it("lets a second's worth through at once, then paces", () => {
    const { g } = clock({ requestsPerSecond: 10, concurrency: 100 });
    const waits = Array.from({ length: 13 }, () => g.acquire(1)).map((a) => (a.ok ? a.waitMs : -1));
    expect(waits.slice(0, 10)).toEqual(Array(10).fill(0));
    expect(waits.slice(10)).toEqual([100, 200, 300]);
  });

  it("halves on a 429, once for a burst of them, and recovers with success", () => {
    const { g, pass, one } = clock();
    const three = [g.acquire(1), g.acquire(1), g.acquire(1)];
    for (const a of three) g.report(lease(a), "throttled");
    expect(g.state.rate).toBe(5);
    pass(1500);
    one("throttled");
    expect(g.state.rate).toBe(2.5);
    for (let i = 0; i < 20; i++) {
      pass(1000);
      one("ok");
    }
    expect(g.state.rate).toBeGreaterThanOrEqual(10);
  });

  it("grows past the hint when the provider bears it, but not without end", () => {
    const { g, pass, one } = clock();
    for (let i = 0; i < 200; i++) {
      pass(1000);
      one("ok");
    }
    expect(g.state.rate).toBe(40);
  });

  it("keeps quiet for as long as the provider asks", () => {
    const { g, pass, one } = clock();
    one("throttled", { retryAfterMs: 5000 });
    const a = g.acquire(1);
    expect(a).toMatchObject({ ok: true, waitMs: 5000 });
    pass(100);
    g.report(lease(a), "throttled", { retryAfterMs: 60_000 });
    expect(g.acquire(1)).toMatchObject({ ok: false, code: "provider_rate_limited" });
  });
});

describe("priority", () => {
  it("keeps places free for someone who is waiting", () => {
    const { g } = clock();
    const background = Array.from({ length: 6 }, () => g.acquire(PRIORITY.background));
    expect(background.filter((a) => a.ok)).toHaveLength(4);
    expect([g.acquire(1).ok, g.acquire(1).ok, g.acquire(1).ok]).toEqual([true, true, false]);
  });

  it("gives a place back when its caller vanished", () => {
    const { g, pass } = clock({ requestsPerSecond: 10, concurrency: 1 });
    expect(g.acquire(1).ok).toBe(true);
    expect(g.acquire(1).ok).toBe(false);
    pass(6 * 60 * 1000);
    expect(g.acquire(1).ok).toBe(true);
  });
});

describe("breaker", () => {
  it("opens at once when access is lost", () => {
    const { g, one } = clock();
    expect(one("auth")).toMatchObject({ breaker: "open", transition: { from: "closed", to: "open", reason: "auth" } });
    expect(g.acquire(1)).toMatchObject({ ok: false, code: "connection_tripped", reason: "auth" });
  });

  it("opens after five outages in a row, not five in all", () => {
    const { g, one } = clock();
    for (let i = 0; i < 4; i++) one("unavailable");
    one("error"); // a real answer, if not a good one
    for (let i = 0; i < 4; i++) one("unavailable");
    expect(g.state.breaker).toBe("closed");
    expect(one("unavailable")).toMatchObject({ breaker: "open" });
  });

  it("tries one request after a while, closes when it works, and waits twice as long when it does not", () => {
    const { g, pass, one } = clock();
    one("auth");
    pass(30_000);
    const trial = g.acquire(1);
    expect([trial.ok, g.acquire(1).ok, g.state.breaker]).toEqual([true, false, "half_open"]);
    expect(g.report(lease(trial), "unavailable")).toMatchObject({ breaker: "open" });
    pass(30_000);
    expect(g.acquire(1).ok).toBe(false);
    pass(30_000);
    expect(one("ok")).toMatchObject({ transition: { from: "half_open", to: "closed" } });
    expect(g.state.trips).toBe(0);
  });

  it("never waits more than an hour", () => {
    const { g, pass, one } = clock();
    one("auth");
    for (let i = 0; i < 12; i++) {
      pass(60 * 60 * 1000);
      one("unavailable");
    }
    expect(g.state.openUntil - g.state.at).toBeLessThanOrEqual(60 * 60 * 1000);
  });

  it("is not opened again by requests that were already on their way", () => {
    const { g } = clock();
    const two = [g.acquire(1), g.acquire(1)];
    g.report(lease(two[0]!), "auth");
    const until = g.state.openUntil;
    expect(g.report(lease(two[1]!), "auth").transition).toBeNull();
    expect([g.state.openUntil, g.state.trips]).toEqual([until, 1]);
  });

  it("closes when a person has reconnected it", () => {
    const { g, one } = clock();
    one("auth");
    expect(g.reset().transition).toMatchObject({ to: "closed" });
    expect(g.acquire(1).ok).toBe(true);
  });
});

/** A client over an in-memory governor; sleeping moves its clock. */
function client() {
  const c = clock();
  const slept: number[] = [];
  const g: GovernorClient = {
    acquire: async (p) => c.g.acquire(p),
    report: async (l, o, d) => c.g.report(l, o, d),
    reset: async () => c.g.reset(),
    state: async () => ({ ...c.g.state, inFlight: c.g.inFlight }),
  };
  return { ...c, client: g, slept, opts: { now: c.now, sleep: async (ms: number) => void (slept.push(ms), c.pass(ms)) } };
}
const cfg = { endpoint: "https://s3.test", bucket: "b", region: "auto", accessKeyId: "AK", secretAccessKey: "secret" };

describe("a governed connection", () => {
  it("fault injection: forced 429s halve the rate, the upload still lands, and the rate recovers", async () => {
    const s3 = fakeS3({ bucket: "b", accessKeyId: "AK" });
    let force = 2;
    const w = client();
    const a = governed(new S3Adapter(cfg, async (u, i) => (force-- > 0 ? xmlError(429, "SlowDown", { "retry-after": "2" }) : s3.fetchFn(u, i))), runner(w.client, w.opts));
    await a.put("x.jpg", new Uint8Array(3), "image/jpeg");
    expect(s3.objects.has("x.jpg")).toBe(true);
    // Halved twice, 10 to 5 to 2.5; then the try that worked raised it by a twentieth of the hint.
    expect(w.g.state.rate).toBe(3);
    expect(w.slept.every((ms) => ms >= 2000)).toBe(true);
    for (let i = 0; i < 20; i++) {
      w.pass(1000);
      await a.head("x.jpg");
    }
    expect(w.g.state.rate).toBeGreaterThanOrEqual(10);
    expect(w.g.inFlight).toBe(0);
  });

  it("gives up on a provider that keeps saying no, with its own answer", async () => {
    const w = client();
    let calls = 0;
    const a = governed(new S3Adapter(cfg, async () => (calls++, xmlError(503, "SlowDown"))), runner(w.client, w.opts));
    await expect(a.head("x")).rejects.toMatchObject({ code: "throttled" });
    expect(calls).toBe(4);
  });

  it("trips on a refused key, says so, and then does not call the provider", async () => {
    const w = client();
    let calls = 0;
    const seen: unknown[] = [];
    const run = runner(w.client, { ...w.opts, onTransition: async (t) => void seen.push(t) });
    const a = governed(new S3Adapter(cfg, async () => (calls++, xmlError(403, "InvalidAccessKeyId"))), run);
    await expect(a.list()).rejects.toBeInstanceOf(AdapterError);
    await expect(a.list()).rejects.toMatchObject({ status: 409, code: "connection_tripped" });
    expect([calls, seen]).toEqual([1, [{ from: "closed", to: "open", reason: "auth" }]]);
  });

  it("works on when the governor itself cannot be reached", async () => {
    const down = async () => Promise.reject(new Error("no object"));
    const s3 = fakeS3({ bucket: "b", accessKeyId: "AK" });
    const a = governed(new S3Adapter(cfg, s3.fetchFn), runner({ acquire: down, report: down, reset: down, state: down }));
    await a.put("x", new Uint8Array(1), "text/plain");
    expect(s3.objects.size).toBe(1);
  });

  it("governs each part of a large upload, and offers only what the provider has", async () => {
    const w = client();
    let turns = 0;
    const count: GovernorClient = { ...w.client, acquire: async (p) => (turns++, w.client.acquire(p)) };
    const a = governed(new S3Adapter(cfg, fakeS3({ bucket: "b", accessKeyId: "AK" }).fetchFn), runner(count, w.opts));
    const u = await a.startUpload!("big", { sizeBytes: 9_000_000, contentType: "video/mp4" });
    await u.write(new Uint8Array(u.partBytes));
    await u.write(new Uint8Array(100));
    await u.complete();
    expect(turns).toBe(4);
    expect([typeof a.presign, a.changes]).toEqual(["function", undefined]);
  });

  it("reads what a failure says about the connection", () => {
    const of = (e: unknown) => outcomeOf(e).outcome;
    expect(of(new AdapterError("x", 507, "full"))).toBe("error");
    expect(of(new AdapterError("x", 500, "down"))).toBe("unavailable");
    expect(of(new CustodyError(409, "connection_tripped", ""))).toBe("auth");
    expect(of(new CustodyError(503, "provider_unavailable", ""))).toBe("error");
    expect(of(new TypeError("fetch failed"))).toBe("unavailable");
  });
});
