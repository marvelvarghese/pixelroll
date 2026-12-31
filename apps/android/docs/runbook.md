# android: runbook

## Build and test
JDK 21 and the Android SDK (`ANDROID_HOME`). Then in `apps/android`:

    ./gradlew :engine:test :app:testDebugUnitTest :app:lintRelease :app:assembleDebug

The app's own tests run its database and its backup without a phone (Robolectric, which fetches Android 16 from Maven Central once, 220 MB).

The APK is `app/build/outputs/apk/debug/app-debug.apk`. It installs beside a release (`app.pixelroll.android.debug`) and talks to stage; another server can be set before signing in.

Where Maven Central answers 429, point Gradle at `maven-central.storage-download.googleapis.com/maven2` in an init script of your own.

## On a phone or an emulator
With one device on adb, `node_modules` at the root, ffmpeg and MinIO:

    MINIO=<path> node scripts/device.mjs [instant] [video] [free] [locked] [wall] [--size-mb 1024]
    node scripts/live.mjs    # signing in, albums, archive and trash, against the real Workers; no phone needed

It runs this repository's server on this machine and measures: how long a photo takes with the app closed; that a large video arrives whole through two cuts and a restart; that a photo is locked, leaves the phone and comes back as it was; how smooth 50,000 photos scroll. **It clears the debug app's data and puts files into the device's camera folder.**

`.github/workflows/android.yml` does all of this on every change. The numbers are in the run's summary.

`./gradlew :app:assembleBench` makes a build that is shrunk as a release is, signed with the debug key and driven by the same script. It is for `device.mjs wall` only, and is never handed out. With `STORE=yes` the wall is measured twice: as adb installs the app, and compiled first as a store has it done. With `-PreadableNames` and `TRACE=wall.trace`, `node scripts/slow.mjs wall.trace` says what the slowest frames do.

## A new permission
Add it to the list in `scripts/check.mjs` with its reason, and to the checklist in the epic. A library's new permission fails the same check.

## A release
Not set up: there is no signing key, and the application id is a proposal until the owner confirms it.

A release names its server, or it does not build, and stage is refused: stage gives the login code to whoever asks, and only a debug build says so.

    ./gradlew :app:assembleRelease -PreleaseServer=https://… -PreleaseWeb=https://…

The second is that server's web page, where an account is deleted; without it the app only says where.
