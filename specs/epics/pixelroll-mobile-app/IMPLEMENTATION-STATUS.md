# pixelroll-mobile-app (PXN): implementation status

As-built ≠ intent. This file records what actually shipped, and every place the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| PXN0: the spec | Written for a native Android app; the design is with the owner | |
| PXN1: it backs up (PXN-1, PXN-5, PXN-8) | Built on `orun/PXN-mobile-app`; what was measured is below | |
| PXN2: the first release | Begun: a wall, viewing, what is safe, and signing in with an email code are there in a first form | |
| PXN3: together | | |
| PXN4: Google Play | The checklist is written; its state is in `play-compliance.md` | |

Nothing is published. No account, release key or listing was made, and no code of another project's app is here.

## As built
- **The engine** (`apps/android/engine`) needs no phone. Its tests run a made-up server and bucket that lose a third of all requests, half of them after they took effect: 60 runs of each way of sending, and every file arrived identical, in one upload.
- **The backup** is started by a new photo, a network, the clock, the charger, a restart, or a person. Long videos have a lane of their own.
- **Connecting R2**: four steps; what Cloudflare shows is pasted and sorted. Tried against a real S3 server for a wrong bucket, a wrong key and a right one; never against Cloudflare.
- **The local server for tests** (`tests/photos-worker/src/live/console-stack.ts`) can store to a real S3 server, so that a phone sends to it directly.
- **No foreground service type** is declared: before Android 14 none is needed, and from then on the app uses none.

## Measured on 2026-12-23, on emulators
| | Android | Result |
|---|---|---|
| A photo taken while the app does not run | 15, on GitHub | in the library after 2.4 to 2.6 s, five times |
| The same | 14, without hardware help | 7.4 to 9.7 s |
| 1 GB video, app closed: storage gone 20 s, network cut 30 s | 15, on GitHub, at 1148832 | **failed**: after the network cut nothing moved for 50 minutes. The cause is not proven |
| The same, and the phone restarted | 14, at ad59cad | whole, in one upload, 885 s |
| 50,000 photos, and every page | | not measured yet |

Found while looking for that cause: a file that had failed was due again after some minutes, and nothing woke the app then. `Wakes.kt` now says, for every way a file can wait, what comes back to it. Android 15 has not been tried again since.

## Departures from the design
- Signing in with Google or GitHub is not in the app. The server's part (phones that stay signed in, and the way back into an app) is built and tested against real SQLite, on this branch and not deployed. The app renews its session and tells of a copied sign-in when the server can; with a server that cannot, it keeps its session of 30 days. The app's sign-in code and the real api-edge and identity-worker were run against each other on 2026-12-23: renewal with 20 requests at once, a cut line, a copied token, ending a phone from another, signing out (PXN-3).
- The tabs Albums, Sharing and Search are not shown until they do something.
- Videos play in Android's own player, which knows less than a modern one.

## Not tested
- A real phone, a real R2 account, a phone maker's battery saver, TalkBack.
