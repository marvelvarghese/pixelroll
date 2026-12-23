# pixelroll-mobile-app: design

Checked against `main` at 1ef8e86, Immich's app at v4.0.1, and the pages in §8, all on 2026-12-23. What it says of licences is a reading of the texts, not legal advice.

## 1. The two ways

**A.** Start from Immich's Flutter app (AGPL-3.0), rename it, and give it PixelRoll's look, sign-in and uploads in pieces.
**B.** Write an app of our own on PixelRoll's API.

| | A: from Immich's app | B: our own |
|---|---|---|
| First version | Timeline, viewer, albums, search and folder choice are there. New: name, look, sign-in, uploads in pieces, what is safe. Out: what PixelRoll does not serve | What §2 lists, and no more |
| Effort | 9 tasks | 13 tasks |
| Of these, the same for both | 4 | 4 |
| Talks to | The Immich gateway. Uploads through `/api/uploads`, so through PixelRoll; straight to the storage needs our own API and a second sign-in beside it | Our own API, straight to the storage where it can |
| Shows how safe a photo is | Needs our own API too | Yes, from the same answers as the console |
| Afterwards | Every Immich release merged by hand or left out. v3 came in July 2026 and v4 in December. The parts we change most, uploads and sign-in, are where merges conflict | Expo's and Android's yearly updates |
| Languages in the repository | Dart, Kotlin and Swift beside TypeScript | Kotlin beside TypeScript, for the upload part |
| Licence | AGPL-3.0 for good. We cannot add an exception for the code of others | Ours: AGPL-3.0, and the owner may add an exception |
| iPhone | At the mercy of Immich's authors (§1.2) | Open |
| Main risk | We carry a large app that we did not write and that moves fast | A timeline and a viewer that feel worse than Immich's at first |

The effort is an estimate from the task list in `implementation-plan.md`, not a measurement. A task is one pull request, as elsewhere in this repository.

**Recommended: B.** The piece that is missing, sending in pieces and going on after a cut, is new work in both. A saves the timeline and the viewer, and costs the iPhone and a merge for every Immich release.

### 1.1 What the AGPL asks, on the Play Store and here
- **Whoever gets the app gets its source** (section 6d): the store page and the app's About page link to the exact source of that build, without charge, for as long as the build is offered. A public repository with a tag for each release does it.
- **Notices stay** (sections 4 and 5): the licence is in the app, and with A also Immich's notices and a dated note that we changed it.
- **No further restrictions** (section 10): our own terms may not limit what the licence allows.
- **With A, the whole app is AGPL-3.0**, and `tooling/attribution` would ask a header of every file taken over. This is one reason to give A a repository of its own.
- Nothing in the licence forbids the Play Store. Immich's own app is there.

### 1.2 Immich's name, and Apple
- **Name and logo.** The AGPL gives no right to a trademark. FUTO has filed "IMMICH" as a trademark, and Immich says that its brand and logo belong to FUTO. No policy for forks was found. So nothing of them is in our app: not in its name, icon, package name, pictures or addresses. "Works with" is not needed either, because our app does not claim it. With A, the name also stays in the notices, where the licence wants it.
- **Apple's App Store.** The Free Software Foundation holds that the store's terms add restrictions the GPL and AGPL forbid. It said so in 2010; Apple's standard terms still say that an app may not be redistributed, while they now give way to open-source licences on copying and changing it. VLC was taken down in 2011 after one of its authors complained.
  - **A:** each author of Immich's code could object. Immich takes contributions without an agreement that hands over rights, so nobody but all of them can give us an exception. That Immich's own app is in the App Store does not cover us. Not impossible, but it can be taken down on one complaint.
  - **B:** the code is ours. The owner may add a permission for app stores (section 7). It has to be there before others contribute to the app, and the app may not contain the few files of this repository that come from Immich (`NOTICE` lists them).

## 2. The first version

| In | Later |
|---|---|
| Sign in with an email code, Google or GitHub, where the server offers them | Signing in with a QR code |
| Choose folders to back up | Rules for each folder |
| Backup by itself, long videos included, and "Back up now" | Files from other apps, "Share to PixelRoll" |
| Timeline of phone and library together | Albums, search, map, people, memories |
| Viewing: zoom, play, live photos, share, delete to the trash | Editing, casting |
| What is safe, what is only on this phone | **Freeing up space on the phone**: deletes originals, so it waits until the rest is proven |
| Deleting the account | Encrypted libraries, which take no file over 95 MB today; the app says so and does not offer them |
| Light and dark, English | Other languages, tablets, widgets, iPhone |

Connecting storage stays in the console. The app opens it there when there is none.

### 2.1 Three tabs
**Photos**, **Backup**, **Safety**. The look is The wall (`../pixelroll-redesign/design.md` §2, on its branch until it merges): photos touch, 4 px between them, everything else quiet; the same colours, the same face. Colours are generated from the console's variables, so that they stay one look.

Words follow the owner's rule: a title and no introduction, one line and one button on an empty page.

### 2.2 What "safe" means
A photo is safe when PixelRoll lists it with as many proven copies as its library wants (`replicaState: ok`). Sent is not safe, and "could not be checked" is said as that, never as safe and never as 0. A photo on the phone is matched to one in the library by its SHA-1, not by its name.

## 3. Backup (B; the uploading itself also in A)

### 3.1 Sending
The routes are those of large uploads (`../pixelroll-large-uploads/design.md` §2): start, ask for addresses, send parts, complete.
- **Every file goes this way over 16 MB**, in the part size the server names. Smaller ones go in one request.
- **Straight to the storage** where the answer says `direct`. A phone app is not bound by a bucket's CORS rule, so this works on buckets where a web page needs one.
- **What has arrived is asked, never remembered.** The app keeps the upload's id and the file's SHA-1, and asks the server where to go on. Addresses for parts are asked for as they are needed, and are not stored or logged.
- **Two uploads at a time.** A person may have fifty unfinished ones. An upload that ended after six days, or after one on Nextcloud, starts again.
- **The original is read**, place included. Android removes the place from a photo unless the app has `ACCESS_MEDIA_LOCATION`. Without it the file would differ from the one on the phone. A person who refuses is told that places will be missing.
- **It is written in Kotlin**, because it has to run when nothing else of the app does. `packages/upload-client` is the reference, and both are held to one set of recorded cases.

### 3.2 Running in the background
Android and Play limit this, and the design follows from it:

| | Means | Limits |
|---|---|---|
| By itself | WorkManager | About 20 minutes in an hour for an app in active use, about 10 minutes in 4 hours for one used less. No such limit while charging |
| "Back up now" | A user-initiated data transfer job, on Android 14 and later; a foreground service before | Started while the app is open. Has a notification |

- Play allows the `dataSync` foreground service for a backup somebody starts, and names "daily auto backup of all new photos" as what it is not for. So the automatic backup does not use one.
- 4 GB at 10 Mbit/s takes 53 minutes. That is a night on the charger, or "Back up now". By itself and off the charger it takes hours to a day, in pieces. Hence "Long videos while charging".
- Each run must be able to stop after any part and lose no more than that part.
- Some makers stop background work harder than Android does. The app shows when it last ran, and says what to change when it has not run for two days.

### 3.3 Signing in
- A session ends 30 days after signing in, whether it is used or not (`SESSION_TTL_MS` in `identity-worker`). A phone would stop backing up without a word. **PXN-2** gives a phone a session of its own that is renewed while it is used, is listed, and can be ended from the console.
- After Google or GitHub the server returns only to addresses of the console. The app needs a return of its own: a link that Android gives to the app, with a code that is exchanged once, not the session itself.
- The session is kept in Android's Keystore and left out of the phone's own backup.

## 4. What the Play Store asks

| Rule | What it means here |
|---|---|
| **Target API.** Since 31 August 2026 new apps and updates target Android 16 (API 36) | Built against it. The oldest Android supported is 10 (API 29), a proposal |
| **Photos and videos.** `READ_MEDIA_IMAGES` and `READ_MEDIA_VIDEO` only where the photo picker cannot do the job, with a declaration. Apps that manage all of a person's photos are the example Play gives | We declare it: backup of all new photos. With "only some photos" chosen, the app works on those |
| **Background services** are declared, with a video of a person starting them | For Android 13 and earlier, and the video shows "Back up now" |
| **Data safety form** and a privacy policy | Declared as collected: email, name, photos, videos, place where a photo has one, device ids if the app sends them. Encrypted on the way: yes. Not end-to-end encrypted. Files pass through PixelRoll to storage the person connected; whether that is "sharing" is checked when the form is filled in |
| **Deleting an account** in the app and on a web page, where the app leads to signing up | Does not exist. **PXN-1**. It says plainly what stays: the files on the person's own storage |
| **Access for the reviewers** to what is behind signing in | A test account that works without a code by email |
| **New personal accounts**: a closed test with at least 12 people, opted in for 14 days without a break, before asking for production | Applies to personal accounts made after 13 November 2023. The rule names personal accounts only, so an organisation's account is not under it |
| **Fee and identity**: 25 US dollars once, from 18 years, an identity check, a real Android phone for a personal account. An organisation needs a D-U-N-S number, which is free | The owner's. A personal account shows the owner's legal name to everyone |
| **No misleading names** | See PXN-F on the word "Pixel" |

A leaves out more: Immich's app asks for the location in the background and for managing media, which a first version of ours does not need.

## 5. Where the code lives
**B: here, in `apps/mobile`.** The API's types are in `packages/contracts`, so a change that breaks the app fails in the same pull request. The app may import `@saas/sdk` and the photo and sign-in types, and a test refuses what comes from Immich.

**A: a repository of its own**, a fork that keeps Immich's history, or no release can be merged. Creating it is the owner's.

### 5.1 With what (B)
**Expo and React Native, with one Kotlin module for §3.** One language and one lockfile with the rest, types shared with the server, and the change feed's client (`PhotoMirror`) to build on, with a database under it. The iPhone app would share all but the Kotlin part. Flutter would do as well for the user, and would mean a second language and a hand-kept copy of the API's types. Both were built here (`IMPLEMENTATION-STATUS.md`). PXN-5 confirms it with a wall of 50,000 photos before anything else is built on it.

## 6. Building and testing
- **On each pull request** that touches the app or the contracts: types, lint, unit tests, a debug APK, and a run in an emulator on GitHub's own Linux runners, which have the hardware help an emulator needs. A workflow of its own, as `storage-conformance.yml` is.
- **The upload tests cut the connection**, stop the app and restart the phone in the middle of a file, against a local PixelRoll with MinIO.
- **`main` deploys to stage and prod.** The app is not part of that: its component only verifies, and a merge publishes nothing to a store.
- **A release** is a tag and a workflow somebody starts. The signing key is the owner's: Google keeps the one people's phones check (Play App Signing), and the upload key is a secret of the release workflow. Neither exists yet.
- **Real phones** before the store: at least a Pixel, a Samsung and a Xiaomi, because makers differ in what they stop.

## 7. The iPhone, next
Not in this epic. It needs an Apple developer account, a Mac to build on, and the permission of §1.2. iOS sends files in the background by itself, one file per request, so pieces would be written out and handed over. The server's API does not change.

## 8. Sources
Read on 2026-12-23.
- AGPL-3.0, sections 4 to 7, 10 and 13: the `LICENSE` of this repository.
- FSF on Apple's store, 2010: <https://www.fsf.org/blogs/licensing/more-about-the-app-store-gpl-enforcement>
- Apple's standard terms: <https://www.apple.com/legal/internet-services/itunes/dev/stdeula/>
- VLC: <https://www.computerworld.com/article/1347653/gplv2-blocks-vlc-from-apple-s-app-store.html> (search result, not read in full)
- Immich joins FUTO, on licence, contributions and trademarks: <https://immich.app/blog/immich-joins-futo>
- The trademark's filing: <https://trademark.justia.com/owners/futo-holdings-inc-5533362> (search result; the register itself was not looked at)
- Immich's app: `mobile/lib/repositories/upload.repository.dart`, `mobile/pubspec.yaml` and `AndroidManifest.xml` in <https://github.com/immich-app/immich/tree/v4.0.1>; the manifest was read on its `main`
- Play, photos and videos: <https://support.google.com/googleplay/android-developer/answer/14115180>
- Play, foreground services: <https://support.google.com/googleplay/android-developer/answer/13392821>
- Play, target API: <https://developer.android.com/google/play/requirements/target-sdk>
- Play, data safety: <https://support.google.com/googleplay/android-developer/answer/10787469>
- Play, deleting accounts: <https://support.google.com/googleplay/android-developer/answer/13327111>
- Play, access for review: <https://support.google.com/googleplay/android-developer/answer/9859455>
- Play, testing for new personal accounts: <https://support.google.com/googleplay/android-developer/answer/14151465>
- Play, fee and account: <https://support.google.com/googleplay/android-developer/answer/6112435>, <https://support.google.com/googleplay/android-developer/answer/10841920>
- Play, impersonation: <https://support.google.com/googleplay/android-developer/answer/9888374>
- Android, limits on background work: <https://developer.android.com/topic/performance/power/power-details>
- Android, user-initiated transfers: <https://developer.android.com/develop/background-work/background-tasks/uidt>
- Android, the place in a photo: <https://developer.android.com/training/data-storage/shared/media>
- GitHub's runners and the emulator: <https://github.blog/changelog/2024-04-02-github-actions-hardware-accelerated-android-virtualization-now-available/>
