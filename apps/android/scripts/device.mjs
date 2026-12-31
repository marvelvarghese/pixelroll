#!/usr/bin/env node
// The app on a phone or an emulator, against this repository's own server and a
// real S3 server (docs/runbook.md). What it shows:
//
//   instant   a photo taken with the app closed is in the library, and after how long
//   video     a large video arrives whole although the network is cut and the
//             phone restarted while it is sent, with the app closed throughout
//   wall      how smooth a wall of 50,000 photos scrolls; with STORE=yes and a build
//             that is not for debugging, once more compiled as a store has it done
//   free      space is freed on the phone: not while a storage is down, not on "Deny", not
//             on a question nobody answers for long, and then on "Allow"
//   locked    a photo is locked, leaves the phone once its copies are proven, opens with
//             the phone's PIN alone, shuts when the app is left, and comes back as it was
//   pages     goes through every page, light and dark, with a picture of each in SHOTS
//
//   MINIO=<path to minio> node scripts/device.mjs [instant] [video] [free] [locked] [wall] [pages] [--size-mb 1024] [--keep]
//
// It needs adb with one device, and node_modules at the repository's root.

import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, createReadStream, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { once } from "node:events";
import { Worker } from "node:worker_threads";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const sizeAt = args.indexOf("--size-mb");
const SIZE = Number(sizeAt >= 0 ? args[sizeAt + 1] : 1024) * 1024 * 1024;
/** On the wall. Fewer for a phone without hardware help. */
const PHOTOS = Number(process.env.WALL_PHOTOS ?? 50_000);
const chosen = args.filter((a) => ["instant", "video", "free", "locked", "wall", "pages"].includes(a));
const wants = (n) => chosen.length === 0 || chosen.includes(n);
const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const APK = process.env.APK ?? fileURLToPath(new URL("../app/build/outputs/apk/debug/app-debug.apk", import.meta.url));
const ADB = process.env.ADB ?? "adb";
const MINIO = process.env.MINIO ?? "minio";
const APP = "app.pixelroll.android.debug";
/** Longer than an emulator without KVM takes to restart. */
const STILL_MS = Number(process.env.STILL_MINUTES ?? 8) * 60_000;
const work = mkdtempSync(join(tmpdir(), "device-"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** No answer from the phone is waited for longer than this: one that hangs would take the whole run with it, and say nothing. */
const ANSWER_MS = 5 * 60_000;
const adb = (...a) => execFileSync(ADB, a, { encoding: "utf8", maxBuffer: 1 << 28, timeout: ANSWER_MS, killSignal: "SIGKILL" }).trim();
const sh = (c) => adb("shell", c);
const quiet = (f) => { try { return f(); } catch { return ""; } };
const children = [];
const say = (...a) => console.warn(new Date().toISOString().slice(11, 19), ...a);

async function until(what, f, seconds, every = 1000) {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    const v = await Promise.resolve().then(f).catch(() => null);
    if (v) return v;
    if (Date.now() > end) throw new Error(`Waited ${seconds} s for ${what}`);
    await sleep(every);
  }
}

function start(cmd, a, env = {}) {
  const log = openSync(join(work, `${children.length}.log`), "w");
  const c = spawn(cmd, a, { cwd: ROOT, env: { ...process.env, ...env }, stdio: ["ignore", log, log] });
  closeSync(log);
  children.push(c);
  return c;
}

const S3 = "http://127.0.0.1:9000";
const API = "http://127.0.0.1:8790";
const call = async (path, body, method = body ? "POST" : "GET") => {
  const r = await fetch(API + path, { method, headers: { authorization: "Bearer usr_owner", "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const j = await r.json();
  if (!r.ok) throw new Error(`${path}: ${JSON.stringify(j.error)}`);
  return j.data;
};

const data = join(work, "s3");
async function s3() {
  mkdirSync(join(data, "conformance"), { recursive: true });
  const c = start(MINIO, ["server", data, "--address", "127.0.0.1:9000"], { MINIO_ROOT_USER: "conformance", MINIO_ROOT_PASSWORD: "conformance-secret" });
  await until("MinIO", async () => (await fetch(`${S3}/minio/health/live`)).ok, 30);
  return c;
}
async function server(scene) {
  const c = start("node", ["tests/photos-worker/console-stack.mjs"], { SCENE: scene, PORT: "8790", ...(scene === "large" ? { PHOTOS: String(PHOTOS) } : {}), ...(scene === "empty" ? { S3_URL: S3 } : {}) });
  await until("PixelRoll", async () => (await fetch(`${API}/__test/state`)).ok, 120);
  const org = (await call("/v1/organizations")).organizations[0].id;
  const library = (await call(`/v1/organizations/${org}/photos/tenants`, {})).libraries[0].id;
  if (scene === "empty") await call(`/v1/organizations/${org}/storage/connections`, { provider: "s3-compatible", label: "Bucket", role: "primary", credentials: { endpoint: "https://minio.test", bucket: "conformance", region: "us-east-1", accessKeyId: "conformance", secretAccessKey: "conformance-secret" } });
  return { c, org, library };
}
/** Everything in the library, by name. */
const listed = async (s) => (await fetch(`${API}/v1/organizations/${s.org}/photos/search`, { method: "POST", headers: { authorization: "Bearer usr_owner", "content-type": "application/json" }, body: JSON.stringify({ libraryId: s.library, limit: 500 }) }).then((r) => r.json())).data;

const ask = (action, extras = "") => /data="([^"]*)"/.exec(sh(`am broadcast --receiver-foreground -a ${action} -n ${APP}/app.pixelroll.android.DebugSetup ${extras}`))?.[1] ?? "";
// The phone's line to this machine (scripts/line.mjs). In a thread of its own: this
// one stands still while it waits for adb. Nobody took the phone's connections
// then, and with 511 of them waiting adb waited too, for ever.
const line = new Worker(new URL("./line.mjs", import.meta.url), { workerData: { mbPerSecond: Number(process.env.MB_PER_SECOND ?? 12), ports: [[8791, 8790], [9001, 9000]] } });
await once(line, "message");
line.unref();
const cut = () => line.postMessage("cut");
const reach = () => { line.postMessage("up"); adb("reverse", "tcp:8790", "tcp:8791"); adb("reverse", "tcp:9000", "tcp:9001"); };
const booted = () => until("the phone", () => quiet(() => sh("getprop sys.boot_completed")) === "1" && quiet(() => sh("ls -d /sdcard/DCIM")) !== "", 1500, 3000);
/** As when somebody swipes it away: no page, no process. Not a force-stop, after which Android runs nothing of an app. */
const close = async () => { sh("input keyevent HOME"); await sleep(1500); sh(`am kill ${APP}`); };
const running = () => quiet(() => sh(`pidof ${APP}`)) !== "";
/** On Android nothing starts by itself in an app that was never opened. */
async function setup(s, backup) {
  sh(`am start -W -n ${APP}/app.pixelroll.android.MainActivity`);
  return ask("setup", `--es server ${API} --es session usr_owner --es org ${s.org} --es library ${s.library} --ez backup ${backup}`);
}
const put = (file, name) => {
  sh("mkdir -p /sdcard/DCIM/Camera");
  adb("push", file, `/data/local/tmp/${name}`);
  sh(`mv /data/local/tmp/${name} /sdcard/DCIM/Camera/${name}`);
  sh(`content call --uri content://media --method scan_file --arg /sdcard/DCIM/Camera/${name}`);
};
const sum = (stream) => new Promise((ok, no) => { const h = createHash("sha1"); let n = 0; stream.on("data", (b) => (h.update(b), (n += b.length))).on("end", () => ok(`${n} bytes, sha1 ${h.digest("hex")}`)).on("error", no); });

function picture(name, n, what = "testsrc2") {
  const file = join(work, name);
  // A real picture, another each time: one pixel's colour in a small PNG would do, but photos are JPEG.
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `${what}=s=1600x1200:d=1,hue=h=${n * 37}`, "-frames:v", "1", "-q:v", "3", file]);
  return file;
}
/** Bytes that are a video to MediaStore (its head says so) and like nothing else after that. */
function video(name) {
  const file = join(work, name);
  const head = join(work, "head.mp4");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=320x240:d=2:r=10", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart", head]);
  const fd = openSync(file, "w");
  let at = writeSync(fd, execFileSync("cat", [head], { maxBuffer: 1 << 26 }));
  // One box that players pass over holds the rest.
  const box = Buffer.alloc(16);
  box.writeUInt32BE(1, 0); box.write("free", 4); box.writeBigUInt64BE(BigInt(SIZE - at), 8);
  at += writeSync(fd, box);
  let block = createHash("sha512").update(String(Date.now())).digest();
  const chunk = Buffer.alloc(1 << 20);
  while (at < SIZE) {
    for (let i = 0; i < chunk.length; i += 64) { if (i % 4096 === 0) block = createHash("sha512").update(block).digest(); block.copy(chunk, i); }
    at += writeSync(fd, chunk, 0, Math.min(chunk.length, SIZE - at));
  }
  closeSync(fd);
  return file;
}

/** What is on the screen, as Android tells it to a screen reader. */
let refused = "";
const dump = () => {
  // Where something on the screen never rests, Android gives none, and the last one would be read again for ever.
  sh("rm -f /sdcard/ui.xml");
  const said = quiet(() => sh("uiautomator dump /sdcard/ui.xml 2>&1"));
  if (!/dumped to/.test(said) && said !== refused) say("no look at the screen:", (refused = said).slice(0, 200));
  return quiet(() => sh("cat /sdcard/ui.xml 2>/dev/null"));
};
/** Does the app draw while nobody touches it? Then the phone gets warm in a pocket. */
const rests = async () => {
  const frames = () => Number(/Total frames rendered: (\d+)/.exec(sh(`dumpsys gfxinfo ${APP}`))?.[1] ?? 0);
  const from = frames();
  await sleep(3000);
  const drawn = frames() - from;
  return drawn;
};
/** What is on the screen. Android's own bars may be too slow after a restart, and it then asks over everything whether to wait. Of this app the same question is a fault, and stays. */
const screen = () => {
  let now = dump();
  for (let i = 0; i < 5 && /"System UI isn[^"]{1,6}t responding"/.test(now); i++) {
    const b = /text="Wait"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(now);
    if (!b) break;
    say("Android's own bars do not answer; waiting for them");
    sh(`input tap ${(+b[1] + +b[3]) >> 1} ${(+b[2] + +b[4]) >> 1}; sleep 3`);
    now = dump();
  }
  return now;
};
// In single quotes when there are double ones in it.
const attr = (node, name) => { const m = new RegExp(` ${name}=(?:"([^"]*)"|'([^']*)')`).exec(node); return m?.[1] ?? m?.[2] ?? ""; };
/** How high the screen is, as it is now. */
const height = () => Number(/x(\d+)/.exec(sh("wm size").split("\n").at(-1))[1]);
const place = (words) => {
  // Of the photos on the wall the one nearest the middle: over those at the edges lies glass.
  if (words instanceof RegExp && /^\^(Photo|Live photo|Video), /.test(words.source)) {
    const mid = height() / 2;
    return [...screen().matchAll(/<node [^>]*>/g)].map(([n]) => ({ n, b: /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(n) })).filter(({ n, b }) => b && words.test(attr(n, "content-desc") || attr(n, "text")))
      .map(({ b }) => [(+b[1] + +b[3]) >> 1, (+b[2] + +b[4]) >> 1]).sort((a, b) => Math.abs(a[1] - mid) - Math.abs(b[1] - mid))[0] ?? null;
  }
  for (const [node] of screen().matchAll(/<node [^>]*>/g)) {
    const said = attr(node, "text") || attr(node, "content-desc");
    const b = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(node);
    if (b && (words instanceof RegExp ? words.test(said) : said === words)) return [(+b[1] + +b[3]) / 2, (+b[2] + +b[4]) / 2].map(Math.round);
  }
  return null;
};
/** A short one, that plays. */
const clip = (name) => {
  const file = join(work, name);
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=480x270:d=30:r=15", "-f", "lavfi", "-i", "sine=d=30", "-c:v", "libx264", "-profile:v", "baseline", "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart", file]);
  return file;
};
/** The same as phones take it now: a film behind the picture, in one file that says so. Longer than theirs, so that a slow one is seen playing. */
const live = (name, n) => {
  const file = picture(name, n);
  const film = execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x240:d=40:r=5", "-c:v", "libx264", "-profile:v", "baseline", "-pix_fmt", "yuv420p", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "-"], { maxBuffer: 1 << 26 });
  const about = Buffer.from(`http://ns.adobe.com/xap/1.0/\0<x GCamera:MicroVideoOffset="${film.length}">`);
  const still = readFileSync(file);
  writeFileSync(file, Buffer.concat([still.subarray(0, 2), Buffer.from([0xff, 0xe1, (about.length + 2) >> 8, (about.length + 2) & 255]), about, still.subarray(2), film]));
  return file;
};
const see = (words) => until(`"${words}" on the screen`, () => place(words), 90, 700);
const press = async (words) => { const [x, y] = await see(words); sh(`input tap ${x} ${y}`); await sleep(1200); };
/** Back, until the wall is there and nothing on it. Only where there is something to go back from: once too often, and the app is left. */
const home = () => until("the wall", () => {
  const now = screen();
  const has = (...words) => words.some((w) => now.includes(`content-desc="${w}"`) || now.includes(`text="${w}"`));
  const over = has("Back", "Close", "Close sheet", "Cancel", "Details", "Also on this phone");
  if (!over && has("Settings") && has("Select")) return true;
  if (over || has("Search")) sh("input keyevent BACK; sleep 1");
  return false;
}, 90, 700);
const SHOTS = process.env.SHOTS;
const shot = async (name) => { await sleep(1500); if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); writeFileSync(join(SHOTS, `${name}.png`), execFileSync(ADB, ["exec-out", "screencap", "-p"], { maxBuffer: 1 << 27 })); } };

/** How much of the middle of the screen has colour. The app's own page has next to none; photos have. */
const pictures = () => {
  const png = execFileSync(ADB, ["exec-out", "screencap", "-p"], { maxBuffer: 1 << 27, timeout: ANSWER_MS, killSignal: "SIGKILL" });
  const b = execFileSync("ffmpeg", ["-v", "error", "-f", "png_pipe", "-i", "-", "-vf", "crop=iw:ih*0.55:0:ih*0.2,scale=80:80", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { input: png, maxBuffer: 1 << 24 });
  let n = 0;
  for (let i = 0; i < b.length; i += 3) if (Math.max(b[i], b[i + 1], b[i + 2]) - Math.min(b[i], b[i + 1], b[i + 2]) > 40) n++;
  return n / (b.length / 3);
};

/** Whether the switch in the line with these words is on; null when there is none. */
const switched = (words) => {
  const nodes = [...screen().matchAll(/<node [^>]*>/g)].map(([n]) => ({ n, b: /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(n)?.slice(1).map(Number) }));
  const at = nodes.find(({ n }) => attr(n, "text") === words)?.b;
  const line = at && nodes.find(({ n, b }) => attr(n, "checkable") === "true" && b[1] <= at[1] && b[3] >= at[3]);
  return line ? attr(line.n, "checked") === "true" : null;
};

/** What the app and Android make of it: the run's end, and what would start it again. */
const stands = () => {
  const jobs = quiet(() => sh(`dumpsys jobscheduler ${APP}`));
  const lines = jobs.split("\n").filter((l) => /JOB #|constraints:|Standby bucket|Run time:|Backoff|Num failures|Ready:|isCharging|Restricted|stopReason|STOP|START|Internal stop/i.test(l) && !/JOB #.*(?<!pixelroll.*)com\.android/.test(l));
  return [quiet(() => ask("state")), `running ${running()}`, quiet(() => sh(`dumpsys connectivity | grep -E "NetworkAgentInfo|Active default" | head -5`)), quiet(() => sh(`am get-standby-bucket ${APP}`)), ...lines.slice(0, 120)].join("\n");
};

/** Reads the library from nothing, scrolls through it, and says how long the frames took. */
const wall = async (s, name) => {
  sh(`pm clear ${APP}`);
  say("set up:", await setup(s, false));
  const from = Date.now();
  const n = await until(`${PHOTOS} photos`, () => { const c = Number(/library (\d+)/.exec(ask("state"))?.[1]); return c >= PHOTOS && c; }, 60 * Number(process.env.WALL_MINUTES ?? 25), 5000);
  say("the library is read:", n);
  const o = { photos: n, readSeconds: Math.round((Date.now() - from) / 1000) };
  sh(`am force-stop ${APP}`);
  const launch = sh(`am start -W -n ${APP}/app.pixelroll.android.MainActivity`);
  o.startMs = Number(/TotalTime: (\d+)/.exec(launch)?.[1]);
  say("it opened after", o.startMs, "ms");
  await sleep(8000);
  const [w, h] = /(\d+)x(\d+)/.exec(sh("wm size").split("\n").at(-1)).slice(1).map(Number);
  const fling = (k) => { for (let i = 0; i < k; i++) sh(`input swipe ${w / 2} ${Math.round(h * 0.8)} ${w / 2} ${Math.round(h * 0.2)} 120`); };
  fling(10); // warm
  await until("pictures on the wall", () => pictures() > 0.05, 120, 3000);
  // Where the time goes, for scripts/slow.mjs. Being watched costs time itself, so these are not the numbers.
  if (process.env.TRACE) {
    sh(`am profile start --sampling 500 ${APP} /data/local/tmp/wall.trace`);
    fling(12);
    sh(`am profile stop ${APP}`);
    await sleep(8000);
    adb("pull", "/data/local/tmp/wall.trace", process.env.TRACE);
    say("a trace of 12 swipes:", process.env.TRACE);
  }
  sh(`dumpsys gfxinfo ${APP} reset`);
  // Android keeps the last 120 frames: asked after every few, for what each part of them took.
  const parts = { app: [], drawing: [] };
  // The same frame may be told of twice.
  const share = (list) => { const v = [...new Map(list).values()].filter((x) => x >= 0 && x < 60_000).sort((a, b) => a - b); const q = (f) => Math.round(10 * v[Math.floor(f * (v.length - 1))]) / 10; return v.length ? { p50ms: q(0.5), p90ms: q(0.9), p99ms: q(0.99), over16ms: `${Math.round((100 * v.filter((x) => x > 16.6).length) / v.length)} %`, frames: v.length } : null; };
  for (let i = 0; i < 10; i++) {
    fling(4);
    for (const [, block] of sh(`dumpsys gfxinfo ${APP} framestats`).matchAll(/---PROFILEDATA---\n([\s\S]*?)---PROFILEDATA---/g)) {
      const [head, ...rows] = block.trim().split("\n").map((l) => l.split(","));
      const at = (r, name) => Number(r[head.indexOf(name)]);
      for (const r of rows) {
        if (at(r, "Flags") !== 0) continue;
        parts.app.push([at(r, "HandleInputStart"), (at(r, "SyncQueued") - at(r, "HandleInputStart")) / 1e6]);
        parts.drawing.push([at(r, "HandleInputStart"), (at(r, "FrameCompleted") - at(r, "SyncQueued")) / 1e6]);
      }
    }
    say("scrolled", i + 1, "of 10; of a frame, in ms:", "app", share(parts.app)?.p50ms, "drawing", share(parts.drawing)?.p50ms);
  }
  // An empty wall is quick to draw, and says nothing.
  o.pictures = await until("pictures on the wall", () => { const p = pictures(); return p > 0.05 && Math.round(p * 100) / 100; }, 120, 3000);
  await shot(name === "wall" ? "wall-scrolled" : "wall-scrolled-compiled");
  o.app = share(parts.app);
  o.drawing = share(parts.drawing);
  const g = sh(`dumpsys gfxinfo ${APP}`);
  const num = (re) => Number(re.exec(g)?.[1]);
  Object.assign(o, { frames: num(/Total frames rendered: (\d+)/), jankyPercent: num(/Janky frames: \d+ \(([\d.]+)%\)/), p50ms: num(/50th percentile: (\d+)ms/), p90ms: num(/90th percentile: (\d+)ms/), p99ms: num(/99th percentile: (\d+)ms/), gpuP50ms: num(/50th gpu percentile: (\d+)ms/), gpuP90ms: num(/90th gpu percentile: (\d+)ms/), slowUi: num(/Number Slow UI thread: (\d+)/), slowDraw: num(/Number Slow issue draw commands: (\d+)/), memoryMb: Math.round(Number(/TOTAL PSS:\s+(\d+)/.exec(sh(`dumpsys meminfo ${APP}`))?.[1]) / 1024) });
  say(`${name}:`, JSON.stringify(o));
  return o;
};

const out = {};
try {
  await booted();
  adb("install", "-r", "-g", APK);
  sh(`pm clear ${APP}`);
  // A test phone may have no way to the internet, only to this machine: Android is not to look for one.
  sh("settings put global captive_portal_mode 0");
  // Images made for tests draw nothing otherwise, and the pictures of the pages are empty.
  quiet(() => sh("setprop debug.hwui.drawing_enabled 1"));
  quiet(() => sh("svc wifi disable; svc data disable; sleep 2; svc wifi enable; svc data enable"));
  for (const p of ["READ_MEDIA_IMAGES", "READ_MEDIA_VIDEO", "READ_MEDIA_VISUAL_USER_SELECTED", "ACCESS_MEDIA_LOCATION", "POST_NOTIFICATIONS"]) quiet(() => sh(`pm grant ${APP} android.permission.${p}`));
  reach();

  if (wants("instant") || wants("video")) {
    let store = await s3();
    const s = await server("empty");
    put(picture("first.jpg", 1), "first.jpg");
    say("set up:", await setup(s, true));
    await until("the first photo", async () => (await listed(s)).some((a) => a.originalName === "first.jpg"), 300);

    if (wants("instant")) {
      out.instantSeconds = [];
      for (let i = 2; i <= 6; i++) {
        await close();
        await sleep(5000);
        const name = `shot-${i}.jpg`;
        const file = picture(name, i);
        const open = running();
        // From before it is written, as a camera writes one.
        const from = Date.now();
        put(file, name);
        await until(name, async () => (await listed(s)).some((a) => a.originalName === name), 300, 250);
        out.instantSeconds.push(Number(((Date.now() - from) / 1000).toFixed(1)));
        say(`${name}: ${out.instantSeconds.at(-1)} s, the app was ${open ? "still in memory" : "not running"}`);
      }
    }

    if (wants("video")) {
      const file = video("Beach.mp4");
      const want = await sum(createReadStream(file));
      say(`a video of ${SIZE} bytes`);
      const pending = async () => (await call(`/v1/organizations/${s.org}/photos/uploads`)).find((u) => u.sizeBytes === SIZE);
      // A slow line may take its time; one on which nothing moves is what is looked for.
      const moving = async (what, done) => {
        let [most, since] = [-1, Date.now()];
        for (;;) {
          const v = await done().catch(() => null);
          if (v) return v;
          // Not a phone that stands still: the test came too late, and says so.
          if (!what.startsWith("the video") && (await listed(s)).some((a) => a.originalName === "Beach.mp4")) throw new Error(`The whole video was there before ${what} was seen`);
          const at = (await pending().catch(() => null))?.receivedBytes ?? most;
          if (at > most) [most, since] = [at, Date.now()];
          if (Date.now() - since > STILL_MS) throw new Error(`Nothing moved for ${STILL_MS / 60_000} minutes, at ${most} of ${SIZE}, waiting for ${what}`);
          await sleep(1000);
        }
      };
      const held = (share) => moving(`${share * 100}% of it`, async () => { const u = await pending(); return u && u.receivedBytes >= SIZE * share && u; });
      put(file, "Beach.mp4");
      await close();
      const from = Date.now();
      const first = await held(0.15);
      say("cut: the storage goes away at", first.receivedBytes);
      store.kill("SIGKILL");
      await sleep(20_000);
      store = await s3();
      await held(0.3);
      say("cut: the phone has no way to the server");
      cut();
      await sleep(30_000);
      reach();
      await sleep(20_000);
      if (args.includes("--talk")) say(stands());
      const before = await held(0.45);
      say("restart, at", before.receivedBytes);
      adb("reboot");
      await sleep(15_000);
      await booted();
      reach();
      say("it is up again; nobody opens the app");
      const done = await moving("the video", async () => (await listed(s)).find((a) => a.originalName === "Beach.mp4"));
      const after = await call(`/v1/organizations/${s.org}/photos/uploads`);
      const r = await fetch(`${API}/v1/organizations/${s.org}/photos/assets/${done.id}/original`, { headers: { authorization: "Bearer usr_owner" } });
      const { Readable } = await import("node:stream");
      const got = await sum(Readable.fromWeb(r.body));
      out.video = { bytes: SIZE, seconds: Math.round((Date.now() - from) / 1000), same: got === want, sent: want, stored: got, sameUpload: first.id === before.id, leftOver: after.length, copies: done.copies };
      say("video:", JSON.stringify(out.video));
      if (got !== want) throw new Error("The video is not what was sent");
    }
    s.c.kill();
    await sleep(1000);
  }

  if (wants("free")) {
    const s = await server("demo");
    const began = Date.now();
    sh(`pm clear ${APP}`);
    for (const p of ["READ_MEDIA_IMAGES", "READ_MEDIA_VIDEO", "READ_MEDIA_VISUAL_USER_SELECTED", "ACCESS_MEDIA_LOCATION", "POST_NOTIFICATIONS"]) quiet(() => sh(`pm grant ${APP} android.permission.${p}`));
    sh("rm -f /sdcard/DCIM/Camera/*; content delete --uri content://media/external/images/media");
    const names = ["free-1.jpg", "free-2.jpg"];
    // Not alike: Cleanup would offer one of them, and it would not be counted here.
    names.forEach((n, i) => put(picture(n, 51 + i, ["testsrc2", "smptehdbars"][i]), n));
    const there = () => sh("ls /sdcard/DCIM/Camera").split("\n").filter((n) => names.includes(n)).length;
    say("set up:", await setup(s, true));
    await until("both in the library", async () => (await listed(s)).filter((a) => names.includes(a.originalName)).length === 2, 300);
    await until("both safe", () => { ask("sync"); return /here 0 /.test(ask("state")); }, 120, 3000);
    const all = (await listed(s)).length;
    // The button has the page's name, and stands below it.
    const go = async () => { await see("Free up space"); const [x, y] = await until("the button", () => { const at = [...screen().matchAll(/<node [^>]*text="Free up space"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/g)]; return at.length > 1 && at.map((m) => [(+m[1] + +m[3]) >> 1, (+m[2] + +m[4]) >> 1]).sort((a, b) => b[1] - a[1])[0]; }, 60); sh(`input tap ${x} ${y}`); };
    const enter = async () => { await press("Free up space"); await see(/^2 items, /); };
    const down = async (name, is) => { const r = await fetch(`${API}/__test/down?name=${name}&down=${is}`); if (!r.ok) throw new Error(`down: ${r.status}`); };
    const stays = (when) => { if (there() !== 2) throw new Error(`${when}: a file is gone from the phone`); };
    await press("Settings"); await press("Backup"); await press("Free up space");
    await see("Nothing to free up");
    await press("Keep the last 30 days");
    await see(/^2 items, /);
    await shot("free");
    await down("b2", true);
    await go();
    await see("Nothing was deleted");
    await see("2 stay: they could not be checked");
    await shot("free-refused");
    stays("with a storage down");
    await down("b2", false);
    await press("Back"); await enter(); await go();
    await until("Android's question", () => place(/^(Deny|Don.t allow)$/i), 120);
    await shot("free-android");
    await press(/^(Deny|Don.t allow)$/i);
    await see("Nothing was deleted");
    stays("after Deny");
    await press("Back"); await enter(); await go();
    await until("Android's question", () => place(/^Allow$/i), 120);
    // Which question it is, by Android's own record of the page: on a fast phone the next is there before the screen was looked at again.
    const questions = () => [...new Set([...sh("dumpsys activity activities").matchAll(/ActivityRecord\{(\w+) [^}]*PermissionActivity[^}]*\}/g)].filter((m) => !/ f\}$/.test(m[0])).map((m) => m[1]))];
    // Somebody goes elsewhere, or the screen goes off: the question goes at once, without anybody coming back.
    for (const [key, back] of [["HOME", () => {}], ["SLEEP", () => sh("input keyevent WAKEUP; wm dismiss-keyguard")]]) {
      const [was] = questions();
      if (!was) throw new Error("Android's question has no page");
      sh(`input keyevent ${key}`);
      await until(`the question gone after ${key}`, () => !questions().includes(was), 60);
      back();
      sh(`am start -W -n ${APP}/app.pixelroll.android.MainActivity`);
      await see("Nothing was deleted");
      stays(`after ${key}`);
      await press("Back"); await enter(); await go();
      await until("Android's question", () => place(/^Allow$/i), 120);
    }
    // The app dies under it: Android starts the page again by itself, and that takes the question back.
    const [left] = questions();
    if (!left) throw new Error("Android's question has no page");
    sh(`run-as ${APP} kill -9 $(pidof ${APP})`);
    await until("the question gone, whose app has died", () => sh("dumpsys activity activities").includes("MainActivity") && !questions().includes(left), 120);
    stays("after the app died");
    // It comes back with the page that was open.
    await home();
    await press("Settings"); await press("Backup"); await enter(); await go();
    await until("Android's question", () => place(/^Allow$/i), 120);
    const [from, [first]] = [Date.now(), questions()];
    if (!first) throw new Error("Android's question has no page");
    let most = 0;
    await until("the question taken back", () => { const now = questions(); most = Math.max(most, now.length); return now.length > 0 && !now.includes(first); }, 200, 500);
    if (most > 1) throw new Error("One question of Android's lay over another");
    out.free = { takenBackAfterSeconds: Math.round((Date.now() - from) / 1000) };
    stays("after a question nobody answered");
    await until("the question again", () => place(/^Allow$/i), 120);
    await press(/^Allow$/i);
    await see(/ freed$/);
    await shot("freed");
    await until("no file on the phone", () => there() === 0, 60);
    // How old the server's answer was when each question ended, whoever ended it: by Android's log of its pages and the server's own clock.
    const ahead = Number(sh("date +%s")) * 1000 - Date.now();
    const { proofs } = await (await fetch(`${API}/__test/state`)).json();
    const pages = new Map();
    for (const [, at, what, id] of sh("logcat -b events -d -v epoch").matchAll(/^\s*(\d+\.\d+) .*wm_(create|finish)_activity: \[\d+,(\d+),.*PermissionActivity/gm)) pages.set(id, { [what]: Number(at) * 1000 - ahead, ...pages.get(id) });
    const asked = [...pages.values()].filter((q) => q.create > began && q.finish).map((q) => ({ ...q, proof: Math.max(...proofs.filter((t) => t < q.create + 1000)) }));
    out.free.proofAgeSeconds = asked.map((q) => Math.round((q.finish - q.proof) / 1000));
    if (asked.length !== 6) throw new Error(`Android asked ${asked.length} times, not 6`);
    if (new Set(asked.map((q) => q.proof)).size !== asked.length) throw new Error("Two questions on one answer of the server");
    // Ninety seconds, and some for a slow machine to close a page.
    if (out.free.proofAgeSeconds.some((n) => !(n <= 100))) throw new Error(`A question stayed open on an old answer: ${out.free.proofAgeSeconds}`);
    ask("sync");
    Object.assign(out.free, { onThePhone: there(), inTheLibrary: (await listed(s)).length, before: all, state: ask("state") });
    if (out.free.inTheLibrary !== all) throw new Error("A photo went from the library");
    if (!/^here 0 /.test(out.free.state)) throw new Error(`The app takes them for something else: ${out.free.state}`);
    say("free:", JSON.stringify(out.free));
    s.c.kill();
    await sleep(1000);
  }

  if (wants("locked")) {
    const s = await server("demo");
    sh(`pm clear ${APP}`);
    for (const p of ["READ_MEDIA_IMAGES", "READ_MEDIA_VIDEO", "READ_MEDIA_VISUAL_USER_SELECTED", "ACCESS_MEDIA_LOCATION", "POST_NOTIFICATIONS"]) quiet(() => sh(`pm grant ${APP} android.permission.${p}`));
    sh("rm -f /sdcard/DCIM/Camera/*; content delete --uri content://media/external/images/media");
    const name = "private.jpg";
    const file = picture(name, 77);
    const want = createHash("sha1").update(readFileSync(file)).digest("hex");
    put(file, name);
    const there = () => quiet(() => sh(`sha1sum /sdcard/DCIM/Camera/${name}`)).split(" ")[0];
    say("set up:", await setup(s, true));
    const asset = await until("it in the library", async () => (await listed(s)).find((a) => a.originalName === name), 300);
    await until("it safe", () => { ask("sync"); return /here 0 /.test(ask("state")); }, 120, 3000);
    const visibility = async () => (await call(`/v1/organizations/${s.org}/photos/assets/${asset.id}`)).visibility;
    // As the app goes by it: where the file says no date, by when it was changed.
    const taken = () => {
      const at = sh(`content query --uri content://media/external/images/media --projection _display_name:datetaken:date_modified --where "_display_name='${name}'"`);
      return /datetaken=(\d+)/.exec(at)?.[1] ?? /date_modified=(\d+)/.exec(at)?.[1].concat("000");
    };
    const date = taken();
    // The newest is the first, at the top.
    const first = async () => {
      const [x, y] = await until("the first photo", () => [...screen().matchAll(/<node [^>]*content-desc="(?:Photo|Live photo|Video), [^"]*"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/g)].map((m) => [(+m[1] + +m[3]) >> 1, (+m[2] + +m[4]) >> 1]).sort((a, b) => a[1] - b[1] || a[0] - b[0])[0], 60);
      sh(`input tap ${x} ${y}`);
      await see("More");
    };
    await first();
    await press("More");
    await press("Move to Locked");
    await see("Set a screen lock first");
    await shot("locked-no-lock");
    if ((await visibility()) !== "timeline") throw new Error("A phone without a lock has locked something");
    sh("input keyevent BACK; sleep 1");
    sh("locksettings set-pin 1357");
    try {
      await press("More");
      await press("Move to Locked");
      await see("Take them off the gallery too");
      await shot("locked-asked");
      // The button is the last with these words.
      const [x, y] = await until("the button", () => [...screen().matchAll(/<node [^>]*(?:text|content-desc)="Move to Locked"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/g)].map((m) => [(+m[1] + +m[3]) >> 1, (+m[2] + +m[4]) >> 1]).sort((a, b) => b[1] - a[1])[0], 30);
      sh(`input tap ${x} ${y}`);
      await until("Android's question", () => place(/^Allow$/i), 120);
      if ((await visibility()) !== "locked") throw new Error("Android was asked before the library had locked it");
      if (there() !== want) throw new Error("The file went before anybody agreed");
      await press(/^Allow$/i);
      await until("the file gone", () => there() !== want, 60);
      if ((await visibility()) !== "locked") throw new Error("The library has it no more, or shows it");
      await home();
      if (screen().includes(name)) throw new Error("Its name is on the wall");
      // The page asks for the phone's PIN, and shuts when somebody goes elsewhere. Android's own page says no more to a script than how to leave it.
      const windows = () => sh("dumpsys window windows").match(/Window\{[^}]*\}/g) ?? [];
      const enter = async () => {
        // Its window is there whether or not Android lets a script read it.
        await until("Android's own page for the PIN", () => windows().some((w) => /Biometric|AuthContainer/i.test(w)) || /PIN|cancel authentication/i.test(screen()), 60).catch((e) => {
          console.error(`windows: ${[...new Set(windows())].join(", ")}\n${quiet(() => sh("logcat -d -t 6000 | grep -iE 'biometric|authenticat|AuthService|keyguard' | tail -40; dumpsys biometric | head -60"))}`);
          throw e;
        });
        await sleep(1500); sh("input text 1357");
        sh("input keyevent 66");
        return see(/^Photo, /);
      };
      await press("Albums");
      await press("Locked");
      await enter();
      if (!/FLAG_SECURE|\bSECURE\b/.test(sh("dumpsys window windows").split("Window #").find((w) => w.includes(`${APP}/app.pixelroll.android.MainActivity`) && w.includes("mAttrs")) ?? "")) throw new Error("A picture of it can be taken");
      sh("input keyevent HOME");
      await sleep(1500);
      sh(`am start -W -n ${APP}/app.pixelroll.android.MainActivity`);
      await sleep(1000);
      if (place(/^Photo, /)) throw new Error("It was still open after the app was left");
      await enter();
      await press(/^Photo, /);
      await press("More");
      await press("Take out of Locked");
      await until("the file back as it was", () => there() === want, 120);
      if ((await visibility()) !== "timeline") throw new Error("It is still locked in the library");
      await until("its date", () => taken() !== undefined, 60);
      out.locked = { sameFile: true, dateMovedByMs: Number(taken()) - Number(date) };
      if (!(Math.abs(out.locked.dateMovedByMs) < 2000)) throw new Error(`It came back with another date: ${date}, now ${taken()}`);
      say("locked:", JSON.stringify(out.locked));
    } finally {
      quiet(() => sh("locksettings clear --old 1357"));
    }
    s.c.kill();
    await sleep(1000);
  }

  if (wants("wall")) {
    const s = await server("large");
    // As adb installs it, nothing is compiled, and Android does that while the wall scrolls.
    out.wall = await wall(s, "wall");
    // As a store installs it: compiled first, by the list in the app of what is worth it. Everything else is anew, the pictures too.
    if (process.env.STORE) {
      // What Android noted while the first one scrolled is not to help the second.
      sh(`pm clear ${APP}; cmd package compile --reset ${APP}`);
      const list = sh(`am broadcast --include-stopped-packages -a androidx.profileinstaller.action.INSTALL_PROFILE -n ${APP}/androidx.profileinstaller.ProfileInstallReceiver`);
      if (!/result=1\b/.test(list)) throw new Error(`The app's list was not taken: ${list}`);
      sh(`cmd package compile -m speed-profile -f ${APP}`);
      const compiled = () => {
        const file = `${sh(`pm path ${APP}`).split("\n")[0].replace(/^package:|\/base\.apk$/g, "")}/oat/${sh("getprop ro.product.cpu.abi").replace("arm64-v8a", "arm64")}/base.odex`;
        const status = /\[status=([^\]]+)\]/.exec(sh("dumpsys package dexopt").split(`[${APP}]`)[1] ?? "")?.[1];
        const kb = Math.round(Number(quiet(() => sh(`stat -c %s ${file}`))) / 1024);
        // Merely checked, not compiled, it is a few dozen KB.
        if (status !== "speed-profile" || !(kb > 500)) throw new Error(`Android compiled nothing: ${status}, ${kb} KB`);
        return { status, kb };
      };
      say("compiled:", JSON.stringify(compiled()));
      const w = await wall(s, "wall, compiled as by a store");
      out.wallAsFromStore = { compiled: compiled(), ...w };
    }
    s.c.kill();
  }
  if (wants("pages")) {
    const s = await server("demo");
    // An emulator has keys of its own, and then shows none.
    quiet(() => sh("settings put secure show_ime_with_hard_keyboard 1"));
    // The emulator's own keyboard asks for the contacts once, over whatever is being tried.
    quiet(() => sh("pm grant com.android.inputmethod.latin android.permission.READ_CONTACTS"));
    // What offers a way back stays longer for whoever asks Android for that, and a slow machine is one.
    sh("settings put secure accessibility_interactive_ui_timeout_ms 60000");
    out.pages = [];
    for (const night of (process.env.NIGHTS ?? "no yes").split(" ")) {
      sh(`cmd uimode night ${night}`);
      // Light on a phone as most are, dark on the narrowest: 411 and 320 of Android's units wide, in few pixels, for one without a graphics card.
      sh(night === "no" ? "wm size 540x1200; wm density 210" : "wm size 320x640; wm density 160");
      await sleep(3000);
      sh(`pm clear ${APP}`);
      for (const p of ["READ_MEDIA_IMAGES", "READ_MEDIA_VIDEO", "READ_MEDIA_VISUAL_USER_SELECTED", "ACCESS_MEDIA_LOCATION"]) quiet(() => sh(`pm revoke ${APP} android.permission.${p}`));
      const page = async (name, words) => { await see(words); await shot(`${name}-${night === "yes" ? "dark" : "light"}`); out.pages.push(name); };
      put(live(`first-${night}.jpg`, night === "no" ? 21 : 22), `first-${night}.jpg`);
      put(clip(`clip-${night}.mp4`), `clip-${night}.mp4`);
      // The phone's own photos first, without an account.
      sh(`am start -W -n ${APP}/app.pixelroll.android.MainActivity`);
      await page("first", "See my photos");
      for (const p of ["READ_MEDIA_IMAGES", "READ_MEDIA_VIDEO", "ACCESS_MEDIA_LOCATION"]) sh(`pm grant ${APP} android.permission.${p}`);
      await press("See my photos");
      await page("phone", /^Video, /);
      // A video plays by itself, stops, and goes on.
      await press(/^Video, /);
      await page("video", "Pause");
      await press("Pause");
      await see("Play");
      await press("Sound on");
      await see("Sound off");
      await press("Back");
      // Then a new person: another server, an email, a code.
      await press("Settings");
      await page("settings-alone", "For backup, albums and sharing");
      await press("Sign in");
      await page("welcome", "Continue with email");
      await press("Use another server");
      // The keyboard stays open: the button that is pressed next has to be above it.
      const typed = async (label, text) => {
        await see(label);
        // Into the field, not on its label: that stands on the edge.
        const field = await until(`the field ${label}`, () => /<node [^>]*class="android\.widget\.EditText"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(screen())?.slice(1).map(Number), 30);
        sh(`input tap ${Math.round(field[0] + (field[2] - field[0]) / 3)} ${Math.round((field[1] + field[3]) / 2)}`);
        const open = await until("the keyboard", () => /mInputShown=true/.test(quiet(() => sh("dumpsys input_method"))) || /type=ime[^\n]*visible=true/.test(quiet(() => sh("dumpsys window"))), 30).catch(() => false);
        if (!open && process.env.KEYBOARD === "must") throw new Error(`No keyboard opened for "${label}"`);
        const holds = () => [...screen().matchAll(/<node [^>]*>/g)].map(([n]) => n).filter((n) => attr(n, "class") === "android.widget.EditText").map((n) => attr(n, "text"));
        // Ctrl and A, then delete: a slow phone drops keys that waited for too long, and says nothing.
        await until(`"${text}" in ${label}`, async () => {
          sh("input keycombination 113 29"); sh("input keyevent 67"); await sleep(1500);
          for (const piece of text.match(/.{1,5}/g)) { sh(`input text '${piece}'`); await sleep(300); }
          await sleep(1200);
          return holds().includes(text);
        }, 120);
        await shot(`typed-${label.toLowerCase().replaceAll(" ", "-")}-${night === "yes" ? "dark" : "light"}`);
        out.typed = { ...out.typed, [label]: open ? "keyboard open" : "no keyboard seen: look at the picture" };
      };
      await typed("Server", API);
      await press("Done");
      await typed("Email", "asha@example.com");
      await page("email", "Send code");
      await press("Send code");
      await typed("Code", "123456");
      await press("Sign in");
      await page("folders", "Start");
      // Through this page and not past it: a switch shows what was chosen, Start starts, and a photo arrives.
      await until("the camera's folder on", () => switched("Camera") === true, 60);
      if (switched("Only on Wi-Fi") !== true) throw new Error("Only on Wi-Fi is not on to begin with");
      await press("Only on Wi-Fi");
      await until("Only on Wi-Fi off", () => switched("Only on Wi-Fi") === false, 30);
      await press("Start");
      await see("Settings");
      await until("the first photo in the library", async () => (await listed(s)).some((a) => a.originalName === `first-${night}.jpg`), 300);
      await until("the library", () => Number(/library (\d+)/.exec(ask("state"))?.[1]) > 60, 120);
      await page("wall", /^Photo, /);
      // At the very top the first photo is clear of the buttons, and opens. Then the card at the left, by a finger that begins beside Android's own edge.
      const box = (re) => [...screen().matchAll(/<node [^>]*>/g)].map(([n]) => ({ n, b: /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(n)?.slice(1).map(Number) })).filter(({ n, b }) => b && re.test(attr(n, "content-desc") || attr(n, "text"))).map(({ b }) => b).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
      const [first] = await until("the first photo", () => { const l = box(/^(Photo|Live photo|Video), /); return l.length && l; }, 60);
      const [over] = box(/^Settings$/);
      if (first[1] < over[3]) throw new Error(`The first photo begins at ${first[1]}, under the buttons that end at ${over[3]}`);
      sh(`input tap ${(first[0] + first[2]) >> 1} ${(first[1] + first[3]) >> 1}`);
      await see("Details");
      await press("Back");
      const wide = Number(/(\d+)x/.exec(sh("wm size").split("\n").at(-1))[1]);
      const card = async () => { sh(`input swipe ${Math.round(wide * 0.2)} ${Math.round(height() * 0.5)} ${Math.round(wide * 0.8)} ${Math.round(height() * 0.5)} 500`); await see("Newest at the"); };
      await card();
      await page("card", "Newest at the");
      await press("Videos");
      sh("input keyevent BACK; sleep 1");
      await see(/^Video, /);
      if (place(/^Photo, /)) throw new Error("A photo is there although only videos were asked for");
      await card();
      await press("Videos");
      await press("Years");
      await page("years", String(new Date().getFullYear()));
      sh("input keyevent BACK; sleep 1");
      await see(/^Photo, /);
      await press(/^Photo, /);
      await page("photo", "Favourite");
      await press("Favourite");
      // And back, for whoever comes here after this.
      await press("In favourites");
      await see("Favourite");
      await press("Back");
      // The one the phone sent has a film in it: it plays, and stops by itself.
      // Of two, the one of this round: the newest is the first. The other one has its place and words already.
      const lives = () => [...screen().matchAll(/<node [^>]*content-desc="Live photo, ([^"]*)"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/g)]
        .filter((m) => !/Only on this phone/.test(m[1])).map((m) => [(+m[2] + +m[4]) >> 1, (+m[3] + +m[5]) >> 1]).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
      const rounds = out.pages.filter((n) => n === "first").length;
      const mine = (await until("the live photo", () => { ask("sync"); const l = lives(); return l.length >= rounds ? l : null; }, 180, 3000))[0];
      sh(`input tap ${mine[0]} ${mine[1]}`);
      await sleep(1200);
      await press("Play the live photo");
      await page("live", "Stop");
      await see("Play the live photo");
      await press("Details");
      await see("Add a description");
      const [w, h] = /(\d+)x(\d+)/.exec(sh("wm size").split("\n").at(-1)).slice(1).map(Number);
      const up = async (words) => { await until(`"${words}" further down`, async () => { if (place(words)) return true; sh(`input swipe ${w / 2} ${Math.round(h * 0.85)} ${w / 2} ${Math.round(h * 0.45)} 600`); await sleep(1500); return false; }, 90, 700); };
      // Not only on the screen, but clear of the bar that lies over its lower end.
      let stood = -1;
      const clear = async (words) => {
        stood = -1;
        await until(`"${words}" clear of the bar`, async () => {
          const p = place(words);
          // Where it stays when it is pushed, it is at the end, and nothing lies over that.
          // On the search page the field floats above the bar.
          const field = [...screen().matchAll(/<node [^>]*>/g)].map(([n]) => n).find((n) => (attr(n, "text") || attr(n, "content-desc")) === "Name, place or date");
          const over = Math.min(h * 0.84, field ? Number(/bounds="\[\d+,(\d+)\]/.exec(field)[1]) - h * 0.03 : h);
          // Twice in the same place: what is above it may still come in and push it down.
          if (p && p[1] === stood) return true;
          if (p && p[1] < over) { stood = p[1]; return false; }
          stood = p?.[1] ?? -1;
          // With the keyboard open the field is higher, and a finger has to begin above both.
          const from = Math.round(Math.min(h * 0.7, over - h * 0.02));
          sh(`input swipe ${w / 2} ${from} ${w / 2} ${Math.round(Math.max(from - h * 0.3, h * 0.1))} 600`);
          await sleep(1500);
          return false;
        }, 90, 700);
      };
      /** On the narrowest phone much of a page is further down. */
      const reach = async (words) => { await clear(words); await press(words); };
      // And back, slowly and not far at once: a sheet that is pulled down at its top goes away.
      const down = async (words) => { await until(`"${words}" further up`, async () => { if (place(words)) return true; sh(`input swipe ${w / 2} ${Math.round(h * 0.6)} ${w / 2} ${Math.round(h * 0.72)} 900`); await sleep(1500); return false; }, 90, 700); };
      await up(/^(Good|Being copied), /);
      await page("details", /^(Good|Being copied), /);
      // Changed, and seen to be; the first of them is taken back.
      await press("Add a description");
      await typed("Description", "On the roof");
      await press("Done");
      await see("On the roof");
      await see("Saved");
      await press("Undo");
      await see("Add a description");
      await down("Add a place");
      await press("Add a place");
      await page("where", "Kathmandu");
      await press("Kathmandu");
      await see(/^Kathmandu, /);
      await down(/\b\d{4}\b.*\d\d?:\d\d/);
      await press(/\b\d{4}\b.*\d\d?:\d\d/);
      await page("date", "Next");
      await press("Next");
      await page("time", "Done");
      await press("Done");
      await see(/^Kathmandu, /);
      await home();
      // Two picked by a held finger that is drawn on, a third with a tap; into a new album, and out of the wall and back.
      // Two that are side by side and are in the library, and one more. Which those are depends on the time of day.
      const some = () => {
        const all = [...screen().matchAll(/<node [^>]*content-desc="((?:Photo|Live photo|Video), [^"]*)"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/g)].map((m) => ({ in: !/Only on this phone/.test(m[1]), y: +m[3], at: `${(+m[2] + +m[4]) >> 1} ${(+m[3] + +m[5]) >> 1}` }));
        const n = all.findIndex((t, k) => t.y > h * 0.15 && t.y < h * 0.7 && t.in && all[k + 1]?.in && all[k + 1].y === t.y && all.slice(k + 2).some((x) => x.in && x.y < h * 0.7));
        return n < 0 ? null : [all[n].at, all[n + 1].at, all.slice(n + 2).find((x) => x.in && x.y < h * 0.7).at];
      };
      await see(/^Photo, /);
      sh(`input motionevent DOWN ${(await until("two side by side", some, 60))[0]}`);
      await sleep(1500);
      // Picking moves them a little.
      const [, second, third] = some();
      sh(`input motionevent MOVE ${second}`); await sleep(300); sh(`input motionevent MOVE ${second}`); sh(`input motionevent UP ${second}`);
      await see("2 selected");
      sh(`input tap ${third}`);
      await page("select", "3 selected");
      await press("Album");
      await page("into-album", "New album");
      await press("New album");
      await typed("Name", "Nepal");
      await press("Done");
      // What it says about it is gone after four seconds; what it did is not.
      await press("Albums");
      await clear("3 photos");
      await page("albums", "Nepal");
      await clear("Nepal");
      await press("Nepal");
      await see(/^Photo, /);
      await page("album", "Add photos");
      await home();
      // What it said is gone by now, and nothing moves.
      await sleep(5000);
      const drawn = await rests();
      say(`${drawn} frames in 3 seconds of rest`);
      if (drawn > 12) throw new Error("The wall is drawn again and again while nobody touches it");
      const [ax, ay] = await see(/^Photo, /);
      const before = screen().match(/content-desc="(Photo|Video), /g).length;
      sh(`input swipe ${ax} ${ay} ${ax} ${ay} 1500`);
      await see("1 selected");
      await press("More");
      await press("Archive");
      await press("Undo");
      await until("the photo back on the wall", () => (screen().match(/content-desc="(Photo|Video), /g) ?? []).length >= before, 60);
      // Two become one, are looked at, and are two again.
      sh(`input motionevent DOWN ${(await until("two side by side", some, 60))[0]}`);
      await sleep(1500);
      const [, beside] = some();
      sh(`input motionevent MOVE ${beside}`); await sleep(300); sh(`input motionevent MOVE ${beside}`); sh(`input motionevent UP ${beside}`);
      await see("2 selected");
      await press("More");
      await press("Stack");
      await press(/, 2 in a stack/);
      await press("2 of 2 in this stack");
      await page("stack", "2 of 2 in this stack");
      await press("More");
      await press("Show this one first");
      await see("1 of 2 in this stack");
      await sleep(2000);
      await press("More");
      await press("Take apart");
      await until("no stack", () => !place(/in this stack/), 60);
      await home();
      // Changed, it is one photo still: its picture is on the phone, and in the library beside the original.
      const files = () => sh("ls /sdcard/DCIM/Camera").split("\n").length;
      const had = files();
      const inLibrary = async () => (await listed(s)).filter((a) => a.edit);
      const photos = (await listed(s)).length;
      // Others are of the same day: it is known by its place on the wall.
      const [lx, ly] = await see(/^Live photo, /);
      await press(/^Live photo, /);
      await press("Edit");
      await page("editor", "Adjust");
      await press("Looks");
      await press("Late sun");
      await shot(`looks-${night === "yes" ? "dark" : "light"}`);
      await press("Done");
      await see(/^Saved\. Undo all in Edit/);
      if (files() !== had + 1) throw new Error("The original is not there any more, or the picture made of it is not");
      const [one] = await until("the edit in the library", async () => { const l = await inLibrary(); return l.length && l; }, 120);
      if ((await listed(s)).length !== photos) throw new Error("The picture made of a photo is in the library as a photo of its own");
      // And back.
      await press("Edit");
      await press("Undo all");
      await see("The original is back.");
      await until("the picture made of it gone", () => files() === had, 30);
      await until("the library's edit gone", async () => (await inLibrary()).length === 0, 90);
      await home();
      // Changed on the web, it is so here as well, and can be taken back here.
      const edited = Buffer.from(JSON.stringify({ version: 1, adjust: { saturation: -100 } })).toString("base64url");
      const r = await fetch(`${API}/v1/organizations/${s.org}/photos/assets/${one.id}/edit`, { method: "PUT", headers: { authorization: "Bearer usr_owner", "content-type": "image/jpeg", "x-pixelroll-edit": edited, "x-pixelroll-edit-revision": "0" }, body: readFileSync(picture(`grey-${night}.jpg`, 5, "testsrc")) });
      if (!r.ok) throw new Error(`The edit was not kept: ${await r.text()}`);
      ask("sync");
      await until("its movement gone, which is the original's", () => { const at = place(/^Live photo, /); return screen().includes("Photo, ") && (!at || at[0] !== lx || at[1] !== ly); }, 90);
      sh(`input tap ${lx} ${ly}`);
      await see("Edit");
      await shot(`elsewhere-${night === "yes" ? "dark" : "light"}`);
      await press("Edit");
      await press("Undo all");
      await see("The original is back.");
      await until("the library's edit gone again", async () => (await inLibrary()).length === 0, 90);
      await home();
      // One card at a time, and nothing is deleted without the question at the end.
      await press("Albums");
      await reach("Tidy up");
      await page("tidy", "Keep");
      await press("Keep");
      await see(/ left$/);
      await press("Back");
      await reach("Cleanup");
      // The line that leads there says it too.
      await see("Back");
      await page("cleanup", /^Nothing to clean up$|to look through$/);
      await press("Back");
      await home();
      // How the wall looks.
      await press("View");
      await page("view", "Sections by date");
      await press("Sections by date");
      await shot(`sections-${night === "yes" ? "dark" : "light"}`);
      await press("Albums");
      await reach("Trash");
      await page("trash", "Trash");
      await press("Back");
      await press("Search");
      await page("search", "Places");
      await reach("Nepal");
      await page("found", /^Photo, /);
      // The country is picked, and stands where "Place" did; now one of its towns.
      await press("Nepal");
      await page("places", "Kathmandu");
      await press("Kathmandu");
      await see(/^Photo, /);
      await press("Camera");
      await page("cameras", "X-T5");
      await press("X-T5");
      await see(/^Photo, /);
      await press("When");
      await see(String(new Date().getFullYear()));
      await shot(`when-${night === "yes" ? "dark" : "light"}`);
      sh("input keyevent BACK; sleep 2");
      await home();
      await press("Settings");
      await page("settings", "Backup");
      await press("Asha Menon");
      await page("account", "This phone");
      await reach("Sign out Old phone");
      await see("Sign out Old phone?");
      await press("Sign out");
      await until("the other phone gone", async () => (await call("/v1/auth/devices")).length === 1, 60);
      await clear("Delete account");
      await press("Back");
      // What the app itself sets: light on a dark phone and back, and what can be read and copied.
      await reach("Photos");
      await page("photos", "Large favourites");
      await press("Back");
      await reach("Appearance");
      await press(night === "yes" ? "Light" : "Dark");
      await page("appearance", "As the phone");
      await press("As the phone");
      await press("Back");
      await reach("Libraries");
      await page("libraries", "Yours");
      await press("Back");
      await reach("Workspace");
      await page("workspace", "Address");
      await press("Back");
      await reach("About");
      await page("about", "Source code");
      await press("Back");
      await down("Backup");
      await press("Backup");
      await page("backup", "Back up now");
      await press("Back");
      await reach("Storage");
      await page("storage", "Family R2");
      await reach("Add storage");
      await page("bucket", "Make a bucket");
      await typed("Name it", "my-photos-kept-here");
      await press("Done");
      await page("key", "Make a key");
      await press("Done");
      await see("Paste what it shows");
      out.pages.push("paste");
      await home();
      await press("Settings");
      await reach("Sign out");
      await down("For backup, albums and sharing");
    }
    sh("cmd uimode night no; wm size reset; wm density reset");
    say("pages:", out.pages.join(", "));
    s.c.kill();
  }
  console.log(JSON.stringify({ device: sh("getprop ro.build.version.release") + " " + sh("getprop ro.product.cpu.abi"), ...out }));
} catch (e) {
  console.error(e);
  // Before anything else is asked of the phone: what it shows.
  console.error("on the screen:", [...screen().matchAll(/<node [^>]*>/g)].map(([n]) => attr(n, "text") || attr(n, "content-desc")).filter(Boolean).join(" | "));
  console.error("frames in 3 seconds of rest:", await rests().catch(String));
  await shot("failed").catch(() => {});
  console.error(stands());
  console.error(quiet(() => adb("logcat", "-d", "-t", "200", "AndroidRuntime:E", "WM-WorkerWrapper:*", "*:S")));
  process.exitCode = 1;
} finally {
  for (const c of children) c.kill("SIGKILL");
  if (args.includes("--keep") || process.exitCode) say("kept:", work); else rmSync(work, { recursive: true, force: true });
}
if (!existsSync(work)) process.exit(process.exitCode ?? 0);
