# pixelroll-mobile-app (PXN): implementation status

As-built ≠ intent. This file records what actually shipped, and every place the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| PXN0: the spec | Written for a native Android app; the design is with the owner | |
| PXN1: it backs up (PXN-1, PXN-5, PXN-8) | Built; what was measured is below | #80 |
| PXN2: the first release | Begun: a wall, viewing, what is safe, and signing in with an email code are there in a first form | #80 |
| Server: phones that stay signed in (PXN-3), deleting an account (PXN-2) | On `main`. Deleting is on for stage and test addresses, off on prod | #77, #79 |
| PXN3: together | Begun: albums, selecting many, archive and trash, Account, Search, details, live photos, stacks, freeing space | #80 |
| PXN4: Google Play | The checklist is written; its state is in `play-compliance.md` | |

Nothing is published. No account, release key or listing was made, and no code of another project's app is here.

## As built
- **The engine** (`apps/android/engine`) needs no phone. Its tests run a made-up server and bucket that lose a third of all requests, half of them after they took effect: 60 runs of each way of sending, and every file arrived identical, in one upload.
- **The backup** is started by a new photo, a network, the clock, the charger, a restart, or a person. Long videos have a lane of their own.
- **Connecting R2**: four steps; what Cloudflare shows is pasted and sorted. Tried against a real S3 server for a wrong bucket, a wrong key and a right one; never against Cloudflare.
- **The local server for tests** (`tests/photos-worker/src/live/console-stack.ts`) can store to a real S3 server, so that a phone sends to it directly.
- **Deleted stays deleted.** A photo somebody deletes from the library for good is not sent again from this phone: not by a look at everything, nor by "Back up now", a new storage, signing in again, or the phone listing the file anew. The app remembers its checksum. Backup says how many are only on the phone for that reason, and there they can be picked and sent again. This holds for a file that was not on the phone when its photo was deleted, too. One that is added again from elsewhere is tied to the phone's by the checksum the server now gives with every photo, and is there once.
- **Account**: the phones that are signed in, ending another one, and "Delete account", which opens the web page and is there only where the server deletes accounts.
- **What photos wait for** is said on Backup when it is not in the app's hands: a network, Wi-Fi, the charger, or a network on which Android found no internet. There Android starts nothing by itself, and "Back up now" does.
- **Details, live photos, stacks.** What the phone knows of a photo is there without a network; camera, place and each copy come from the server. A live photo plays from the library, without sound; one that is only on the phone does not play yet. A stack is one photo on the wall. Picking it and deleting it deletes that one photo, and the next of the stack is seen, as on the web.
- **Free up space** is built as `design.md` §3.3 says. Android deletes at the moment somebody allows it, so nothing can be looked at again after that. A video over 32 MB on a storage that gives no checksum always stays, because the server cannot prove it in time. Without the permission to see where photos were taken nothing goes: the app then sees another file than the one it would delete.
- **One way to sign out** ends what runs, waits for it, and takes the library off the phone. The list of the phone's own photos stays only for the same person, workspace and server.
- **No foreground service type** is declared: before Android 14 none is needed, and from then on the app uses none.

## Measured on 2026-12-23 and 24, on emulators
| | Android | Result |
|---|---|---|
| A photo taken while the app does not run | 15, on GitHub, three times | in the library after 2.3 to 2.6 s, fifteen of fifteen |
| The same | 14, without hardware help | 7.4 to 9.7 s |
| 1 GB video, app closed: storage gone 20 s, the line cut 30 s, the phone restarted | 15, on GitHub | whole after 261 s, in one upload: as many bytes and the same SHA-1 in the storage as on the phone |
| The same, a cut line, and the phone restarted | 14, at ad59cad | whole, in one upload, 885 s |
| 50,000 photos | 15, on GitHub, drawn in software | read in 21 s, opens in 2.9 s, 316 MB; scrolling 73 ms a frame at the median, 92 % late. How much of it is the app's is not known |
| 50,000 photos, to tell the app's share from the drawing | 14, without hardware help, debug build | 852 and 36 ms at the median (445 and 36 with 2,000 photos). **These decide nothing:** they were taken with pictures missing |
| 5,000 photos with their pictures, by the test as it is now | 14, without hardware help, debug build | ten of ten scrolls; of a frame at the median 231 ms are the app's and 50 ms the drawing's. Too slow a machine to speak for a phone |
| The same as a release is built (R8), measured only | 14, without hardware help | 34 ms the app's and 75 ms the drawing's |
| After the review of #80: every page at 411, a new photo five times, 300 MB through two cuts and a restart | 14, without hardware help | all 17 pages; 9 to 15 s; whole, in one upload |
| Every page, light at 411 and dark at 320 units wide | 15, on GitHub, and 14 | all 17, with the keyboard open on every page with a field and the button above it |
| The wall again, to tell the app's share from the drawing | 15, on GitHub, twice | none: it hung, and the test was why (below). Build, backup and pages were green in the second run, at de13bd66 |

**The first page could not be left by "Start".** The pages read what was chosen from the preferences, and were not drawn again when it changed: "Start" stayed grey, and the switches for folders showed the old state. The page test had always gone past with "Not now". Reading a preference is now something a page is told of (`Prefs.kt`), `PagesTest` taps every switch, and the walk on the emulator goes through "Start" until a photo has arrived.

**What a walk to the end showed.** Two accounts, one after the other on one phone, from signing in through connecting storage to a photo that arrived. Photos picked with a drawn finger were lost when the library changed meanwhile, and one picked before it was sent dropped out once it had been. A session that was over was not told of while there was nothing to send. All three are fixed and tested (`PagesTest`, `ChosenTest`, `BackupTest`).

**A made-up server hid a fault.** After #80 the app asked the server for photos it did not find in the wall's list, and could not read the real answer: the made-up server of the test gave another. A library read anew then never came to its end. The test now runs the app's database and sync against the real photos-worker (`scripts/live.mjs`), and every route in `Api.kt` is read from the real Workers there. One photo that cannot be read is left out and the rest goes on, and after a day without a successful reading Backup says so.

**What was tried for a smoother wall, and left out.** The goal is the app's own part under 16 ms for 95 % of frames. Its slowest frames make new rows. On the emulator without hardware help, 5,000 photos, by turns with the same build without the change, share of frames over 16 ms: rows made ready one screen ahead, 71 and 71 % (without: 72, 70); a photo's spoken words made only when asked for, 60, 63, 67 % (60, 67, 68); one element for a photo instead of two, 58, 67, 66 % (the same three); the app's own code on the list of what Android compiles first, 49, 55 % (48, 53). None helps clearly.

**adb installs the app uncompiled**, so every number for the wall so far includes Android compiling it meanwhile. A store has it compiled first, by a list its libraries bring along. The same build that way: 48 and 53 % over 16 ms, against 63 and 63 %. On GitHub, with 50,000 photos, it makes no clear difference: 16 % over 16 ms compiled first, 19 % as adb installs it, where the two runs before had 15 and 13 %. The wall as a release is now measured both ways in one run. The app is no faster for it, the goal of 5 % is not met, and these emulators, drawing without a graphics card, cannot settle it: a real phone has to.

**Why the wall hung.** Since 01:02 on the 24th the phone's traffic went through `device.mjs` itself, which stands still while it waits for adb. Nobody took the app's connections, the tiles stayed empty, and at 511 waiting ones adb stopped as well: shown on an emulator, where the 560th stopped it and ending the script freed it. The line is a thread of its own now (`line.mjs`), the numbers are printed after every step, and the wall fails when it has no pictures. Every wall number between is void.

**What was taken for a stall on Android 15 was none.** The test cut the line by taking `adb reverse` away, which leaves open connections alone, so the video arrived during the "cut", and the test then waited for 45 % of an upload that was over. `device.mjs` now has a line of its own that it can cut in the middle of a file, and notices when it came too late. Looking for the stall led to `Wakes.kt`: for every way a file can wait, what comes back to it.

## Departures from the design
- Signing in with Google or GitHub is not in the app. The server's part (phones that stay signed in, and the way back into an app) is on `main` since #77. The app renews its session and tells of a copied sign-in when the server can; with a server that cannot, it keeps its session of 30 days. The app's sign-in code and the real api-edge and identity-worker were run against each other on 2026-12-23: renewal with 20 requests at once, a cut line, a copied token, ending a phone from another, signing out (PXN-3).
- The tab Sharing is not shown until it does something. Search has no map: neither has the web.
- Videos play in Android's own player, which knows less than a modern one.

## Not tested
- A real phone, a real R2 account, a phone maker's battery saver, TalkBack.
