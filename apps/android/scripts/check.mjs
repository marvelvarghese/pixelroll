#!/usr/bin/env node
// What can be said of the Android app without building it, and, given a merged
// manifest, of what a build made of it (docs/runbook.md):
//
//   node scripts/check.mjs [merged AndroidManifest.xml]
//
// Permissions are held to a list, because each is something a person is asked for
// or Google asks about, and a library can add one without anybody noticing.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/** Every permission the app may have, and why. */
export const ALLOWED = {
  "android.permission.INTERNET": "talks to PixelRoll and to the person's storage",
  "android.permission.ACCESS_NETWORK_STATE": "keeps to Wi-Fi where that was chosen",
  "android.permission.READ_MEDIA_IMAGES": "backs up photos; declared to Google Play",
  "android.permission.READ_MEDIA_VIDEO": "backs up videos; declared to Google Play",
  "android.permission.READ_MEDIA_VISUAL_USER_SELECTED": "works with only the photos somebody picked",
  "android.permission.READ_EXTERNAL_STORAGE": "the same up to Android 12",
  "android.permission.ACCESS_MEDIA_LOCATION": "keeps the place in a photo",
  "android.permission.POST_NOTIFICATIONS": "shows a backup that somebody started",
  "android.permission.RUN_USER_INITIATED_JOBS": "\"Back up now\" from Android 14",
  "android.permission.FOREGROUND_SERVICE": "\"Back up now\" up to Android 13",
  "android.permission.USE_BIOMETRIC": "opens Locked with the phone's own lock; nobody is asked for it",
  "android.permission.WAKE_LOCK": "WorkManager",
  "android.permission.RECEIVE_BOOT_COMPLETED": "the backup is planned again after a restart",
  "app.pixelroll.android.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION": "androidx.core, for the app itself",
};

export function permissions(manifest) {
  return [...manifest.matchAll(/<uses-permission(?:-sdk-23)?\s[^>]*?android:name="([^"]+)"/g)].map((m) => m[1].replace(/^app\.pixelroll\.android\.debug\./, "app.pixelroll.android."));
}

export function problemsOf(manifest) {
  const out = permissions(manifest).filter((p) => !(p in ALLOWED)).map((p) => `${p} is not on the list in scripts/check.mjs`);
  if (!/android:allowBackup="false"/.test(manifest)) out.push("allowBackup must be false: the session and the list of photos stay on the phone");
  if (/android:usesCleartextTraffic="true"/.test(manifest)) out.push("cleartext traffic is allowed");
  return out;
}

/** Nothing of another project's app is copied here (specs/epics/pixelroll-mobile-app/design.md §2). */
export function problemsIn(path, text) {
  const out = [];
  if (/immich/i.test(text)) out.push(`${path} names Immich`);
  if (/Google Photos/i.test(text)) out.push(`${path} names Google Photos`);
  if (/\bLog\.[vidwe]\(|println\(|printStackTrace/.test(text)) out.push(`${path} writes to the log, where a session or a name could end up`);
  return out;
}

function files(dir) {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (["build", ".gradle", ".kotlin", "node_modules"].includes(f)) return [];
    return statSync(p).isDirectory() ? files(p) : /\.(kt|xml)$/.test(f) ? [p] : [];
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const manifest = process.argv[2] ?? join(root, "app/src/main/AndroidManifest.xml");
  const problems = [
    ...problemsOf(readFileSync(manifest, "utf8")),
    ...files(root).filter((f) => !/[\\/](test|androidTest)[\\/]/.test(f)).flatMap((f) => problemsIn(relative(root, f), readFileSync(f, "utf8"))),
  ];
  for (const p of problems) console.error(p);
  if (problems.length) process.exit(1);
  console.warn(`android: ok (${new Set(permissions(readFileSync(manifest, "utf8"))).size} permissions, all on the list)`);
}
