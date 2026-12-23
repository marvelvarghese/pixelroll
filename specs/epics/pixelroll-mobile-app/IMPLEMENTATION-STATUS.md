# pixelroll-mobile-app (PXN): implementation status

As-built ≠ intent. This file records what actually shipped, and every place the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| PXN0: the spec | Written; waits for the owner's choice (PXN-A) | |
| PXN1: the server is ready | | |
| PXN2: it backs up | | |
| PXN3: it shows | | |
| PXN4: the Play Store | | |

Nothing of the app is built. No account, key, repository or listing was made, and no code of Immich's app is here.

## Tried while planning, 2026-12-23
Whether an Android app can be built and run in the cloud environment these tasks are worked on in. Two empty apps from the tools' own templates, outside the repository.

| | Result |
|---|---|
| Android SDK (API 36, build tools 36.0.0, NDK), Flutter 3.50.4 | Install |
| Flutter: debug APK and its test | Built, passed |
| Expo 58 with React Native 0.88: release APK, for the emulator's processor | Built in 6 minutes |
| Android 14 in the emulator | Starts in about 8 minutes, in software: the machine has no `/dev/kvm` |
| Both apps in it | Installed and started. Their words were read from the screen's accessibility tree, and a button pressed in the Flutter one counted |

- **Slow.** Starting an app took over 14 seconds while a build ran, and Android's own parts stopped answering for a while. It does for "does it start and go through these steps". It does not for how smooth a wall scrolls, how long a battery lasts, or what a maker's phone stops.
- **No pictures.** The small test image used (`aosp_atd`) draws nothing, so screenshots are blank. An ordinary image was not tried.
- **`repo.maven.apache.org`** (Maven Central) answered 429, too many requests. It is reached, not refused. Gradle was pointed at Google's mirror, `maven-central.storage-download.googleapis.com`, and that was enough. `plugins.gradle.org` sends on to the first for some files, so the mirror has to come first in the list.
- **No host had to be allowed** for any of this.
- **Not tried:** anything of PixelRoll in an app, uploads from a phone, the emulator on GitHub's runners, Google Play.
- The two apps were signed with the throwaway debug keys the tools use. No release key was made.
