# android: runbook

## Build and test
JDK 21 and the Android SDK (`ANDROID_HOME`). Then in `apps/android`:

    ./gradlew :engine:test :app:testDebugUnitTest :app:lintRelease :app:assembleDebug

The APK is `app/build/outputs/apk/debug/app-debug.apk`. It installs beside a release (`app.pixelroll.android.debug`) and talks to stage; another server can be set before signing in.

Where Maven Central answers 429, point Gradle at `maven-central.storage-download.googleapis.com/maven2` in an init script of your own.

## On a phone or an emulator
With one device on adb, `node_modules` at the root, ffmpeg and MinIO:

    MINIO=<path> node scripts/device.mjs [instant] [video] [wall] [--size-mb 1024]
    node scripts/live-auth.mjs    # signing in, renewing and ending, against the real api-edge and identity-worker; no phone needed

It runs this repository's server on this machine and measures: how long a photo takes with the app closed; that a large video arrives whole through two cuts and a restart; how smooth 50,000 photos scroll. **It clears the debug app's data and puts files into the device's camera folder.**

`.github/workflows/android.yml` does all of this on every change. The numbers are in the run's summary.

## A new permission
Add it to the list in `scripts/check.mjs` with its reason, and to the checklist in the epic. A library's new permission fails the same check.

## A release
Not set up: there is no signing key, and the application id is a proposal until the owner confirms it.
