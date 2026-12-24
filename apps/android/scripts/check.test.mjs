import assert from "node:assert/strict";
import { test } from "node:test";
import { permissions, problemsIn, problemsOf } from "./check.mjs";

const app = (p) => `<manifest><uses-permission android:name="${p}" /><application android:allowBackup="false"/></manifest>`;

test("a permission on the list passes, another does not", () => {
  assert.deepEqual(problemsOf(app("android.permission.INTERNET")), []);
  assert.match(problemsOf(app("android.permission.MANAGE_EXTERNAL_STORAGE"))[0], /not on the list/);
  assert.match(problemsOf('<uses-permission-sdk-23 android:name="android.permission.CAMERA"/> android:allowBackup="false"')[0], /CAMERA/);
});

test("a debug build's own permission is the app's own", () => {
  assert.deepEqual(permissions(app("app.pixelroll.android.debug.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION")), ["app.pixelroll.android.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION"]);
});

test("the phone's own backup must be off", () => {
  assert.match(problemsOf("<application/>")[0], /allowBackup/);
});

test("other apps' names and logging are found", () => {
  assert.equal(problemsIn("a.kt", "val x = 1").length, 0);
  assert.equal(problemsIn("a.kt", 'Log.d("x", token)').length, 1);
  assert.equal(problemsIn("a.xml", "Works like Immich").length, 1);
});
