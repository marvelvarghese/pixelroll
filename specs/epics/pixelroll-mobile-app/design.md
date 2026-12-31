# pixelroll-mobile-app: design

Android's and Google's rules here were read on 2026-12-23; `play-compliance.md` and `research.md` have the addresses.

## 1. How it is laid out
Four tabs with the web's names: **Photos, Albums, Sharing, Search**. The account picture opens **Settings**: Backup, Storage, People, Free up space, and one step deeper all the rest. A ring round the picture means something is being sent.

What people know stays where they know it: a wall by day, two fingers to change its size, a handle on the edge that goes through the years, a photo that swipes to the next, press and drag to select. Google's name, icons, colours and exact screens stay out (Play and Google's own rules).

The look is The wall (`../pixelroll-redesign/design.md` §2): white or black, one petrol, 4 px between photos, Mona Sans, headings a little wide. It is written down in one file, `ui/Look.kt`, so that an iPhone app could take it over. The drawings are a private page of the owner's, and they are drawings.

**Settings** uses the web's names and order: Storage, People, Import; then Libraries, AI, Apps, General, Notifications, Billing & plan (no price, no link to one), Config; then Account with Profile, Security activity, dark mode, Sign out. Backup and Free up space, which only a phone has, stand above them.

**First start:** sign in, connect storage, choose folders. Who skips the storage is asked again on the empty wall and on Backup, and nothing is called safe.

**Words** follow the owner's rule: a title and no introduction, one line and one button on an empty page.

## 2. No other project's code
We learn from what Immich does and from its public API. Nothing is copied or translated from it, because then the App Store would be closed to us later (FSF: Apple's terms conflict with the AGPL, and only the authors can make an exception). The app is Kotlin and takes no code from this repository's packages either, so none of the files listed in `NOTICE` come along; `scripts/check.mjs` refuses their name. What licence the app's own code has is the owner's to decide (PXN-C).

## 3. Backup
### 3.1 Sending
The routes of large uploads (`../pixelroll-large-uploads/design.md` §2).
- Up to 16 MB a file goes in one request. Above that in parts, of the size the server names.
- **Straight to the person's storage** where the server says so, with an address for each part and nothing of the session. After two refusals the rest goes through PixelRoll.
- **What has arrived is asked, never remembered**, so a run can end at any moment. A stop loses one part at most.
- **The original**, place included. Android takes the place out unless the person allows `ACCESS_MEDIA_LOCATION`; the app says when places are missing.
- A photo is known by its SHA-1, worked out once and kept until the file changes.
- Videos over 200 MB have a lane of their own, so that photos do not wait behind them.
- What the server refuses is tried again later and later, not on every run.

### 3.2 When it runs
| | Android's means | |
|---|---|---|
| A photo was taken | a trigger on the phone's list of photos, then expedited work | usually seconds to two minutes |
| There is a network again; every four hours; hourly on the charger | WorkManager | also after a restart |
| "Back up now" | a user-initiated transfer; before Android 14 a foreground service | at once, as long as it takes |

**"Instant" is not promised.** Google Play allows no foreground service for an automatic backup, and Android gives an app 20 minutes an hour when it is used often, 10 in four hours when less, and no such limit on the charger. It does not hold after a force-stop, when the app was not opened for eight days, when the day's share is used up, or on phones whose maker stops apps (Samsung, Xiaomi, Oppo, OnePlus, Huawei, Honor). The app says when it last ran, and after two days without a run how to allow it.

4 GB at 10 Mbit/s take 53 minutes: one evening on the charger, or "Back up now".

### 3.3 Safe
A photo is safe when PixelRoll lists it with as many proven copies as its library wants. Sent is not safe. What could not be checked is said as that, never as safe and never as 0. What leads on the page follows the console's order (`Safety.kt`).

**Before a file goes from the phone** that is not enough: it is how the photo stood at the last look. The app works the file's checksum out anew, and the server finds out at that moment whether the photo is stored as its rules ask, with every provider asked (`…/photos/assets:prove`). Not proven, not known, not reached, another file, another library or account: it stays, and the page says why. Android asks the person, once for up to 500 files, the oldest first. An answer is relied on for a minute and a half; then the question is taken back and everything is found out again. The photo stays in the library and on the wall, and does not count as deleted. The last 30 days are kept on the phone unless somebody turns that off. It never starts by itself, and needs Android 11.

**The question is Android's own page, and nothing can be checked after "Allow".** So it stands no longer than a minute and a half on one answer of the server, and goes at once when somebody leaves, the screen goes off, the page behind it goes, or the app dies under it. What remains: a second or so after the phone wakes, the seconds until an app that died is back (Android 11 starts it only when somebody opens it again), and an app that is force-stopped while the question is in front, which only `adb` does. Until the app runs again the question stays, on a proof that may be old.

## 4. Connecting storage
For somebody who has never seen Cloudflare:
1. **Make a bucket.** A name is ready to copy; a button opens the right page.
2. **Make a key.** The two things to choose there are named.
3. **Paste what it shows**, all at once or one by one. The app finds the key, the secret and the address. The account's id is inside the address, so nobody looks for it.
4. **Connected**, after a test file was saved, read and removed.

Keys are in memory while this is open and nowhere else on the phone. The page cannot be photographed, and the clipboard is emptied after a secret was pasted. **The web console could use the same field** (for its own epic).

Services that need the owner's registration show "Not available yet".

## 5. What is kept on the phone
A SQLite file with the phone's photos and a copy of the library from the change feed, the session sealed in the Keystore, and small pictures. The phone's own backup of the app is off. Signing out removes all of it and never a photo.

## 6. What the server lacks
| | Task |
|---|---|
| Deleting an account and everything known of it | PXN-2 |
| A session that lasts while a phone uses it: today 30 days, used or not | PXN-3 |
| A way back into the app after Google or GitHub: the return goes to the console's addresses only | PXN-3 |
| Reporting, blocking and terms for shared albums, comments and links | PXN-12 |
| Asking about many files at once, "do you have these?": today one request each | later, if a new phone is slow to catch up |
| Messages to a phone (a comment, an invitation) | later; it needs Google's service or polling |

## 7. Building
Kotlin 2.5, Compose with Material 3, WorkManager, OkHttp, Coil. No Google services, no analytics, no crash reports. Android 10 (API 29) and later; target API 36.

`apps/android` is a component that only verifies: a merge to `main` deploys and publishes nothing of it. `.github/workflows/android.yml` builds, lints and tests it, holds its permissions to a list, checks for 16 KB pages, and runs it on an emulator against this repository's own server.

## 8. Out of scope
iPhone (later: it needs a Mac, an Apple developer account and PXN-C; the server and the look carry over). Search by what is in the picture (paused by the owner). Encrypted libraries, while the server says they are off. Selling anything in the app, and any link that leads to a checkout.
