# pixelroll-mobile-app: research
Date: 2026-12-23.

**Source labels**
- [read]: the page itself was fetched and the quote is copied from it.
- [search-only]: only a title, counts or snippet was seen in search results. The page was not opened.
- "How common" is a judgement from this sample, not a measurement.

**Limits**
- Reddit needed a login.
- Individual Immich GitHub issues were not opened: this session's GitHub access does not cover that repository. They appear by title, date and comment count from GitHub issue search. Titles are the reporters' claims.
- Play Store pages show only a few "most relevant" reviews each, so they are illustrations, not a sample.
- Evidence for Ente, Amazon Photos and Dropbox is thin or old. Older items are dated.

## A. What people complain about

### 1. Does not run in the background (most common; every service checked has a source, though Dropbox and Amazon ones are old)
- Google Photos, Android Authority 2026-08-19 [read]: "users have long complained that... Google Photos stops backing up photos in the background despite being granted exceptions for background use". Unreleased "Overnight backup" strings say: "Keep Photos open and don't lock your device". https://www.androidauthority.com/google-photos-overnight-backup-apk-teardown-3700294/
- Immich #21921 (2025-09, 48 comments, closed) "Android: background sync works 0% of the time" https://github.com/immich-app/immich/issues/21921 ; #26115 (2026-02, 38 comments, closed) "...does not sync photos in background despite disabled battery optimizations" https://github.com/immich-app/immich/issues/26115 ; #29845 (2026-07, after v3.0.0) "...does not run at all after the app has been backgrounded" https://github.com/immich-app/immich/issues/29845 [all search-only]. 19 issues since 2025 have both "android" and "background" in the title.
- Immich v3.0.0 notes, July 2026 [read]: "Previously, the background backup on Android was limited to newly taken photos"; it now also "warns you when battery optimization and notification settings might interfere". https://immich.app/blog/v3.0.0-release
- Ente help [read]: "Background sync isn't currently consistent on iOS and on certain Android devices." https://ente.com/help/photos/features/backup-and-sync/
- OneDrive help [read]: "Closing the app can prevent automatic uploads." https://support.microsoft.com/en-us/onedrive/automatically-save-photos-and-videos-with-onedrive-for-android
- Synology blog [read]: background tasks run "when the phone is being charged". https://blog.synology.com/?p=1844
- Amazon Photos review, 2021 (old) [read]: "photos don't seem to be auto uploading any more". https://play.google.com/store/apps/details?id=com.amazon.clouddrive.photos
- Dropbox review, 2019 (old) [read]: "photos never get uploaded unless the app stays open". https://play.google.com/store/apps/details?id=com.dropbox.android

### 2. Large videos fail or restart (very common, strongest for self-hosted)
- Immich review, 2026-12-18 [read]: "Completely unusable without chunk uploads. can't upload any of my videos". https://play.google.com/store/apps/details?id=app.alextran.immich
- OneDrive review, 2026-05-15 [read]: "a video file that is 1.14GB in size, and it keeps it uploading over and over again". https://play.google.com/store/apps/details?id=com.microsoft.skydrive
- Synology review, 2026-12-01 [read]: "videos all backup at the same time and jam each other, and restart again". https://play.google.com/store/apps/details?id=com.synology.projectkailash
- Immich #30747 (2026-08) "Large videos never finish backing up: non-resumable POST + 3 fixed concurrent lanes... + 19-minute background cancel" https://github.com/immich-app/immich/issues/30747 ; #32422 (2026-10) 4.8 GB video aborted on Android https://github.com/immich-app/immich/issues/32422 [search-only]

### 3. Unclear what is backed up; stuck counts and loops (common)
- Google Photos review, 2026-08-07, 756 found helpful [read]: "it only shows about 1/20 of the photos and videos I actually have". https://play.google.com/store/apps/details?id=com.google.android.apps.photos
- OneDrive, Microsoft Q&A, 2023 (old) [read]: "I realise it's stopped uploaded, check the onedrive app settings and camera upload is switched off again." https://learn.microsoft.com/en-us/answers/a/11616933
- Amazon Photos review, 2022 (old) [read]: "there's no indication if you've already uploaded a file". https://play.google.com/store/apps/details?id=com.amazon.clouddrive.photos
- Immich #22101 (2025-09, 59 comments) "Continous Upload Loop at Mobile" https://github.com/immich-app/immich/issues/22101 ; #28576 (2026-05, 52 comments) "keeps retrying already-uploaded assets" https://github.com/immich-app/immich/issues/28576 [search-only]

### 4. Fear around free-up-space and delete (fewer reports, highest stakes)
- Laptop Mag, 2022 (old) [read]: "Without warning, I accidentally deleted something important to me". They deleted cloud copies and the phone copies went too; recovered from Trash. https://www.laptopmag.com/how-to/how-to-delete-images-from-google-photos-without-deleting-them-on-your-phone
- 9to5Google, 2025-12-19, on Google's own explainer [read]: "This is where some users might end up confused." https://9to5google.com/2025/12/19/google-photos-delete-content-guide/
- Immich #26024 (2026-02, open) "Free Up Space does not move backed-up photos and videos to device's trash" https://github.com/immich-app/immich/issues/26024 ; #33737 (2026-11, open) an asset deleted on the server is still shown, "Free Up Space then offers the original for removal" https://github.com/immich-app/immich/issues/33737 [search-only]

### 5. Slow (common, usually tied to 1 and 2)
- Google's own unreleased string [read, Android Authority link in theme 1]: "Backing up is slower when you're not using the app."
- OneDrive review, 2026-10-01, 149 helpful, about general sync [read]: "other files will take hours, days, weeks to show up". Play link in theme 2.
- Immich #21022 (2025-08, 68 comments) "Incredibly Slow Backup Sync on iOS": iOS, not Android. https://github.com/immich-app/immich/issues/21022 [search-only]

### 6. Battery and heat (moderate)
- Synology review, 2026-10-30 [read]: "it will overheat your phone, and it will drain your batter and you still won't have everything backed up". Play link in theme 2.
- Android Authority on Google Photos [read]: if it backs up aggressively "your only real option today is to turn backups off entirely" (2026-01-14); Google was building "Optimize backup for battery life". https://www.androidauthority.com/google-photos-battery-saving-feature-3632262/
- Immich #31637 (2026-09) "an asset the server rejects is re-uploaded in full on every backup run, 69 GB sent in 80 minutes" https://github.com/immich-app/immich/issues/31637 [search-only]

### 7. Duplicates (moderate)
- Google Photos, Samsung Community, 2025-08 [read]: "thinks that every photo on my phone is new and has not been backed up... I really don't want it to back up 9k photos as duplicates!" https://us.community.samsung.com/t5/Discussions/Google-Photos-Duplicates/td-p/3330855
- Immich #20978 (2025-08, 54 comments) "remote deletions are reuploaded after having cleared trash" https://github.com/immich-app/immich/issues/20978 ; #19243 (2025-06) moving local files causes "re-upload and duplicate key value violation" https://github.com/immich-app/immich/issues/19243 [search-only]

### 8. Lost metadata (less often reported; people notice late)
- Nextcloud forum (not one of the named apps) [read, title]: "GPS position from Pixel 8 Pro removed from EXIF when using Upload". https://help.nextcloud.com/t/gps-info-in-metadata-getting-lost-when-using-nextcloud/172283
- Platform rule [read]: unredacted EXIF needs ACCESS_MEDIA_LOCATION at runtime plus setRequireOriginal(). https://developer.android.com/training/data-storage/shared/media
- Immich #31289 (2026-09, open) motion photos moved by Smart Switch "lack standard MicroVideo metadata and are not recognized" https://github.com/immich-app/immich/issues/31289 [search-only]
- No strong 2025-2026 source found for Google Photos or Ente.

### 9. Storage price and caps (common as background annoyance; thin direct quotes)
- OneDrive review, 2026-06-28, 73 helpful [read]: "storage I paid for is inaccessible to me. Sync won't work, photos won't back up". Play link in theme 2.
- 9to5Google, 2026-05-14 [read]: new Google accounts "only 5GB until you link a phone number". https://9to5google.com/2026/05/14/google-account-free-storage-changes-15gb/
- Google [read]: Google One prices rose from 2026-07-27, in selected countries only. https://support.google.com/googleone/answer/17251824

## B. What Android 14-16 allows

### Finding out about a new photo
- NEW_PICTURE / NEW_VIDEO: dead since Android 7. "The system no longer sends" them; "affects all apps". https://developer.android.com/about/versions/nougat/android-7.0-changes [read]
- The replacement is a content-trigger job on MediaStore (JobInfo.addTriggerContentUri, or WorkManager addContentUriTrigger). https://developer.android.com/reference/android/app/job/JobInfo.Builder [read]
- **Delay.** AOSP Android 16 source: default 10 s after the last change, capped at 2 min after the first; an app may set as low as 0.5 s and 1 s. That is when the job becomes eligible, not when it must run. https://android.googlesource.com/platform/frameworks/base/+/refs/heads/android16-release/apex/jobscheduler/service/java/com/android/server/job/controllers/JobStatus.java [read]
- **One-shot.** Re-schedule at the end of each run. Changes during the run carry over to the next job. More than 50 changed URIs gives a null list, so always do a full MediaStore reconcile too. https://developer.android.com/topic/performance/background-optimization [read]
- **Reboot.** The raw job does not survive on 14-16: AOSP 14, 15 and 16 throw "Can't call addTriggerContentUri() on a persisted job". The current reference says newer releases may support it, so check at runtime. WorkManager keeps work in its database and declares a BOOT_COMPLETED reschedule receiver. Expect it back after boot, but test it. Photos taken in the gap need the reconcile. https://developer.android.com/reference/android/app/job/JobInfo.Builder ; https://android.googlesource.com/platform/frameworks/base/+/refs/heads/android16-release/apex/jobscheduler/framework/java/android/app/job/JobInfo.java [read]
- **Force stop.** The app stays stopped until the user opens or indirectly uses it; Android 15 also cancels pending intents. https://developer.android.com/about/versions/15/behavior-changes-all [read]

### Uploading it
- **Expedited job.** Runs as soon as possible and bypasses Doze, standby and battery-saver network limits while quota lasts; guaranteed only about 1 minute. It allows only network, storage and persistence constraints, so **the trigger job itself cannot be expedited**. Pattern: trigger job, then enqueue an expedited upload. Same JobInfo.Builder page [read].
- **Quotas** (https://developer.android.com/topic/performance/power/power-details , saved quota.txt [read]; approximate, "not a guarantee"):

| Bucket | Regular jobs | Expedited | Network |
|---|---|---|---|
| Active | 20 min / 60 min | 30 min / 24 h | yes |
| Working set | 10 min / 4 h | 15 min / 24 h | yes |
| Frequent | 10 min / 12 h | 10 min / 24 h | yes |
| Rare | 10 min / 24 h | 10 min / 24 h | disabled |
| Restricted | once a day, 10 min | 5 min / 24 h | disabled |

- Charging lifts job limits, except for the restricted bucket.
- **Android 16** ends the unlimited runtime for the active bucket, for jobs started while the app is visible, and for jobs running beside a foreground service. https://developer.android.com/about/versions/16/behavior-changes-all [read, saved priv.txt]
- **Restricted bucket.** From Android 13, 8 days without interaction. Taking photos in the camera app is probably not interaction with ours (inference). Exempt: apps the user sets to "unrestricted", apps with an active widget, companion device apps. https://developer.android.com/topic/performance/appstandby [read]
- **Doze.** Needs the phone unplugged, still and screen off, so it rarely blocks the moment of capture (inference). It does hit the long tail: big videos and overnight backlog. https://developer.android.com/training/monitoring-device-state/doze-standby [read]
- **Foreground service from the background** is blocked from Android 12, with exemptions. The useful one: "The user turns off battery optimizations for your app." https://developer.android.com/develop/background-work/services/fgs/restrictions-bg-start [read]
- **dataSync service:** 6 h per 24 h when targeting Android 15+; opening the app resets it; cannot start from BOOT_COMPLETED. https://developer.android.com/develop/background-work/services/fgs/timeout [read]
- **User-initiated data transfer job (Android 14+):** no standby quota, right for "Back up now" and big videos, but must be scheduled while the app is visible (narrow exceptions). https://developer.android.com/develop/background-work/background-tasks/uidt [read]
- **Battery exemption prompt.** Play forbids the direct prompt unless the core function is harmed. Google's table lists "Task automation app... new photo management" as acceptable: arguable for us, not certain. Opening the settings list is always allowed. Doze page above [read].
- **Photo access.** Full READ_MEDIA_* is allowed for apps whose core is managing all photos, such as gallery apps, subject to Play review. If the user grants only selected photos, new ones are not visible (inference). Saved photo.txt [read].

### Tricks to avoid
- Accessibility service to stay alive: Play requires a declaration and approval, and backup is not an accessibility purpose. https://support.google.com/googleplay/android-developer/answer/10964491 [read]
- Companion device pairing with no real device: the exemption is meant for a paired device; faking one is a review risk (judgement).
- Permanent foreground service, invisible overlay, silent high-priority push: capped at 6 h, needs a visible overlay on 15+, and pushes get downgraded, respectively [read]. The Doze page says not to start a service "just to prevent the system from determining that your app is idle".

### When "instant" can and cannot be promised
**No unconditional promise is possible.**

**Usually seconds to about 2 minutes** (design estimate, not measured) when all hold: near-stock Android, full photo access, network allowed by the user's settings, app used recently or set to unrestricted, expedited quota left, and a photo or short clip.

**Cannot be promised** when: the app was force-stopped; the phone has rebooted and work is not yet rescheduled; the app is in the rare or restricted bucket; quota is spent (long bursts, large videos); battery saver or a vendor killer is on; there is no allowed network; or access is limited to selected photos.

**Honest wording:** "New photos usually back up within a minute or two. Large videos may wait until you open the app or charge." Always show the time of the last successful backup.

## C. Vendor battery savers
dontkillmyapp.com scores Samsung, Xiaomi, OnePlus and Huawei 5/5 (worst) and Oppo 4/5. Its steps often describe old versions. No settings were tested on a device.

| Vendor | What it does | What the user must change |
|---|---|---|
| **Samsung** | Apps unused about 3 days and hurting "system health" go to Sleeping (jobs, alarms, foreground services restricted). About 16 days unused: Deep sleeping, active only when opened. Samsung may re-add removed apps (dontkillmyapp). Samsung says foreground services work as intended from One UI 6 for apps targeting Android 14. | Settings > Battery and device care > Battery > Background usage limits > Never sleeping apps, add app. Also app Battery > Unrestricted. A deep link to the list exists. |
| **Xiaomi / Redmi / POCO** | "In default settings, background processing simply does not work right" (MIUI). | App > Power/Battery > No restrictions; Apps > Background autostart > on; turn off "Pause app activity if unused"; lock in Recents. |
| **Oppo** | Services killed at screen-off (reported for F1S, old); auto-start off. | Search "App battery management" > app > Allow background activity + Allow auto launch; lock in Recents. |
| **OnePlus** | Among the most severe limits; the battery setting has reverted by itself. | Same two switches; lock in Recents so the setting sticks; older OxygenOS: turn off Deep/Advanced optimization. |
| **Huawei** | App launch manager; PowerGenie on some EMUI 9+ phones kills apps not on Huawei's list. | Settings > Battery > App launch > app > Manage manually, all toggles on. PowerGenie can only be removed with adb: do not ask users to. |
| **Honor** | Same App launch model. | App launch > turn off Manage automatically > Auto-launch, Secondary launch, Run in background on; lock in Recents. |

Sources, all [read]:
- Samsung: https://developer.samsung.com/mobile/app-management.html , https://www.samsung.com/us/support/answer/ANS00088422/ , https://dontkillmyapp.com/samsung
- Xiaomi: https://dontkillmyapp.com/xiaomi ; HyperOS 3 steps from a third party, DriveQuant: https://info.drivequant.com/hubfs/Tuto%20Smartphones%20-%20EN/Xiaomi/Xiaomi%20-%20HyperOS%203.0%20-%20EN.pdf . No official Xiaomi page found.
- Oppo / OnePlus: https://dontkillmyapp.com/oppo , https://dontkillmyapp.com/oneplus ; switch names from Huawei Health's instructions for those phones: https://consumer.huawei.com/en/support/content/en-us15848664/ , https://consumer.huawei.com/ph/support/content/en-us15848666/ . No own-brand page found.
- Huawei: https://dontkillmyapp.com/huawei . Honor: https://www.honor.com/uk/support/content/en-us00406923/ , https://consumer.huawei.com/en/support/content/en-us15848660 (dontkillmyapp has no Honor page).

App-side: detect the brand, show only that brand's steps, and judge health by whether scheduled runs actually happened, since many of these switches cannot be read reliably.

## What a new app could do better, ranked
1. Reliable background backup that tells the user when it is blocked (A1, C).
2. Resumable, chunked video upload with a separate lane so videos do not block photos (A2).
3. A plain status: last success, what is waiting, and why (A3).
4. Safe free-up-space: re-check the server copy, use the device trash, separate "phone only" from "everywhere" (A4).
5. No re-upload loops or duplicates: content hash, stop after repeated rejection (A3, A6, A7).
6. Battery limits the user controls, plus a real "back up now" (A5, A6).
7. Keep GPS, dates and motion photos, and say so if location access is refused (A8).
8. Clear storage limits and price before backup fills them (A9).
