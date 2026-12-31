# pixelroll-photos-api (PXA): implementation status

As-built ≠ intent. This file records what actually shipped, and every place the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| PXA0: the spec | ✅ Shipped 2026-12-21, with the grand epic's PX0 | [#3](https://github.com/marvelvarghese/pixelroll/pull/3) |
| PXA1: pipeline at full breadth | ✅ Shipped 2026-12-23; the corpus ran on stage (below) | [#56](https://github.com/marvelvarghese/pixelroll/pull/56) |
| PXA2: albums, sharing and partners | ✅ The API shipped 2026-12-23 and was checked on stage (below); its pages in the web app are PXC's | [#59](https://github.com/marvelvarghese/pixelroll/pull/59) |
| PXA3: library features | ✅ The API shipped 2026-12-23 and was checked on stage (below); its pages in the web app are PXC's | [#60](https://github.com/marvelvarghese/pixelroll/pull/60) |
| PXA4: change feed and multi-device | ✅ The API shipped 2026-12-23 and was checked on stage (below); the web app that uses it is PXC's | [#60](https://github.com/marvelvarghese/pixelroll/pull/60) |
| PXA5: what the new pages need | Not begun | |

## PXA1 as built
- **`packages/media`** reads what a file says about itself, from one to three ranged reads: EXIF, XMP, size and rotation, video tracks, Apple's and Android's metadata, and where a preview or a motion photo's video is. No dependencies. JPEG, PNG, WebP, GIF, TIFF, HEIC, HEIF, AVIF, DNG, CR2, CR3, NEF, NRW, ARW, RAF, ORF, RW2, PEF, SRW, MP4, MOV and 3GP.
- **The pipeline** is load → metadata → stills → clip → commit → pair, and any step may run twice. A file no picture can be made of gets an icon and a reason; a service that does not answer is retried, then becomes a failed job.
- **Routes:** `GET …/photos/jobs`, `POST …/photos/jobs:retry`, `POST …/photos/assets:inspect`, and `…/assets/{id}/playback` and `/motion` beside `/thumbnail`, `/preview` and `/original`. Files answer range requests. `GET …/assets/{id}` gives the camera, place and words as `details`.
- **Live photos:** an iPhone's two files are joined by their content id, whichever comes first, or by the app naming the video (`x-pixelroll-live-video`). The video is an asset of its own, `hidden`, and its still is `live`. A Google or Samsung motion photo stays one file and its video is served from inside it.
- **Schema:** `photos_index_020`: `photos_asset_media` (what the pipeline made) and `photos_job` (work not done yet, one row per asset and kind, so other work on assets can use it).
- **Fixed on the way:**
  - D1 takes 100 variables in a query and the tests' SQLite takes more, so a month with 100 photos, or a sync page of 100 assets, would have failed on D1. Lists are now one variable, and the tests hold to D1's limit.
  - The edge dropped `x-pixelroll-filename` and `x-pixelroll-taken-at`, and CORS refused them, so the console could not upload.
  - A burst taken in one second could lose photos between two pages of a month.
  - A file name outside Latin-1 failed in the SDK and in the Immich gateway.
  - The same file sent twice at once answered 500.

- **The corpus on stage (2026-12-23), with the real Images and Media Transformations:** 200 of 204 files got a thumbnail. Two more got the icon they should. It found what no fake had, fixed with PXA2:
  - A HEIC motion photo was refused (9516): the picture was cut 8 bytes too late, with the head of the video's box still on it.
  - Seven RAW files from older cameras (Fujifilm SuperCCD, Nikon D1X) stated half their height.
  - A file whose picture could not be made lost its date, place and camera too. It now keeps them.
  - A fragmented MP4 is refused every time, without a code. It plays from the original, with an icon (see the known limits).
  - **Photos already stored** with these faults put themselves right: the 04:00 UTC cron runs every photo of the first pipeline, and every RAW read before 24 December 2026, through this one once, a hundred a day for each tenant (`renewOutdated`). Those that failed are among its usual retries.

## PXA2 as built
- **Whose photos are whose.** Until now everyone in a workspace saw every photo in it. Now each person has a library of their own, made on their first visit, and sees another's photos only as a member of that library (`PUT …/libraries/{lib}/members/{usr}`), through an album, or as a partner. One SQL condition says so (`packages/photos-db/src/library-access.ts`), and every read that names a photo uses it. Locked photos are their owner's alone.
- **What this changes for a workspace that already had photos.** Its one library stays with the person who set photos up. Whoever else added photos to it becomes an editor of it on their next visit, so nobody loses sight of a photo of their own; they go on seeing the rest of that library, as before. Whoever added nothing starts with an empty library, and no longer sees the others' photos until its owner adds them (`ensureLibrary`). The Immich gateway follows the same rule. PixelRoll had no users when this shipped.
- **Albums** with an owner, editors and viewers; a cover, an order, and likes and comments that can be turned off. A person adds only photos that are theirs to share, never what someone else showed them.
- **Shared links** to an album or to single photos: `…/photos/shared-links` for their maker, and `/v1/public/photos/shares/{key}` for a visitor, who sends no session and is limited by address. Password, expiry, download, upload and metadata are the maker's choices. A new link gives no downloads and shows no details unless asked.
  - **Where details are not shown, no byte of an original leaves**, because a file says itself where, when and with what it was taken. So downloads need `showMetadata`: asking for one without the other is refused, and hiding details ends downloads. A visitor gets only the pictures and videos PixelRoll made. A video, live or not, plays there only if a preview was made of it; most H.264 videos have none, and show as a still.
  - Made pictures are stripped of EXIF and XMP by our own code, whatever Images leaves in, and a made video that says where or when is not kept. A visitor's page cursor is a photo's id, not its time.
  - Every request checks the link again from the start.
  - **Where there is a password**, the pass a visitor gets for it goes in the `x-share-pass` header and is taken nowhere else. What a browser fetches by address alone, a video or a download, has a ticket there (`POST …/shares/{key}:tickets`): for that one part of that one photo, or that one archive. An address ends up in logs and histories, and with a pass in it would open the whole link for twelve hours. A ticket is good for ten minutes, and for a video or an original for as long as it takes to play or load, twelve hours at most. It opens nothing the link no longer shares.
- **Partners**, one way each, and whether their photos are among one's own is the other person's choice.
- **Someone who leaves the workspace** is out of everything shared: their links are deleted, partners end both ways, they leave other people's albums and libraries, and their own albums are no longer shared. A library they own stays shared, because others may have photos in it; so do photos they put in other people's albums. No photo is deleted, and coming back brings none of it back. membership-worker reports it (`POST /v1/internal/organizations/{org}/members/{usr}:ended`), and the 04:00 UTC cron looks for people it did not hear of, and acts only if membership says that their membership is over, not merely that they have no role (`member` in the authorization context, which membership-worker has yet to send: until then the cron ends nothing) (`apps/photos-worker/src/member-ended.ts`). `GET …/members/{usr}/sharing` says beforehand what would end.
- **Timeline** across a person's libraries: `…/photos/timeline/buckets`. `kind=image|video` narrows it, `covers=true` gives each month a photo to stand for it, and a month can be read oldest first with `order=asc` (PXA-15).
- **The Immich gateway** shows each person the libraries they are in; someone new on a server gets their own.
- **Schema:** `photos_index_021` and `photos_control_020`.
- **On stage (2026-12-23):** both migrations are on stage and prod; the routes for libraries, timeline, albums, links and partners passed, and so did the Immich conformance run. Of the 204 sample files, 201 got a thumbnail, 2 the icon they should, and the fragmented MP4 is still refused. All 402 pictures and 5 videos made of them, from 71 files with a place among others, say nothing of place, time or camera. No photo was stored there: no storage is connected.

## PXA3 as built
- **Tags** are one person's, named by their whole path ("Places/Nepal"). A file's own keywords become its owner's tags the first time it is read.
- **Stacks:** a photo is in one at most. `?stacks=collapse` on a timeline, and `collapseStacks` in a search, show one photo for each.
- **Memories** are worked out when asked for, by the day on the camera's own clock. Only what a person says about one (saved, hidden, seen) is stored.
- **Places:** `packages/places` has every town of 5,000 people or more from GeoNames (CC BY 4.0, credited in `NOTICE`), so a photo's coordinates are sent to nobody. A photo inside a far larger city is named after the city.
- **Search, map and statistics** look only at a person's own libraries. Words are looked for in the name, title, description, camera, place and tags.
- **Changes by hand** (`…/photos/assets:update`): favourite, archive, lock, and when, where, title, description and stars. They are kept apart from what the file says, so reading it again does not undo them. The file itself is not changed.
- **Trash:** 30 days, then the 04:00 UTC cron deletes for good. A photo's rows go in one batch; its files are noted in that batch and deleted right after, and again later if the provider was down (30 tries, at most a day apart). An editor of a library can trash and restore any photo in it; only whoever added a photo, or the library's owner, can delete it for good or replace its file. A photo is claimed before it is deleted, so one restored at the same moment is kept, and a file that any photo names is never deleted. Someone who only looks at a library sees none of its trash, in a list, a search, a count or by id, except photos they added themselves.
- **Replace** (`PUT …/assets/{id}/original`): the new file is on storage before the old one goes. What was known only from the old file goes at that moment: what models read in it, its place and camera, and its pictures, which nobody is shown again even if none can be made of the new one. What a person said about the photo stays, and so do its tags, and a live photo's video. Of two replacements at once, one is refused (409) and its file removed.
- **Copies:** `GET …/assets/{id}` lists the original's copies as `details.replicas` (connection, state, last check, size), for the people of its library only.
- **Downloads:** `downloads:plan` splits photos into archives of up to 500 files and 2 GB; `downloads:archive` streams one as a ZIP. A shared link that allows downloads has `/archives`.
- **Someone else's locked photo** is not named to an editor who has the same file: `assets:check` leaves it out, and uploading it answers 409 without saying why.
- **Folders:** the folder an upload names (`x-pixelroll-folder`), or else the month its original is filed under.
- **Events:** `photos.asset.created`, `.trashed`, `.restored`, `.deleted`, `photos.album.shared` and `photos.link.created`, with ids and no names. A webhook can subscribe to them.
- **Schema:** `photos_index_022`.

## PXA4 as built
- **The feed:** `GET …/photos/changes?since=` (a cursor, or `now`) or `?device=`, and `POST …/photos/changes:ack`. A page is a piece of the workspace's one ordered log, holding each thing as this person sees it now, so reading one twice does no harm. What they may no longer see is a `delete`; what was never theirs is left out.
- **Being let into or put out of** an album or a library is a change of its own to that person. What a library, album or partner new to a device holds is read from its own route, once.
- **An album's photos** come as `album_asset` whenever the album starts or stops showing one, for whatever reason: added, removed, trashed, locked or brought back.
- **`PhotoMirror` in the SDK** keeps a copy of all a person sees, from the feed. It is meant for the web app (PXC), the mobile apps and the sync client (PXM).
- **The CLI** has `photos upload | search | set | trash | restore | changes` and `albums list | create | add | remove`.
- **Proven by** `tests/photos-worker/src/photos-devices.test.ts`: two mirrors and the real CLI through api-edge's photos facade, and random days of three people with two devices each, where every device must end with what a new one would read. CI runs three of them; 99 were run while building.
- **PXA3 and PXA4 on stage (2026-12-23):** `photos_index_022` is on stage and prod; `tests/photos-worker/stage/groups.mjs` passed in full, 79 checks over every group, and so did the Immich conformance run. The storage hub's route that deletes a file is not reached from outside, on stage or prod. **Not checked there:** anything with a stored photo (deleting, restoring, replacing or downloading a real one), since no storage is connected, and several people or devices, since there is one test user. Both rest on the tests.
- **No migration.** The Immich gateway keeps its own feed (`…/libraries/{lib}/changes`) and cursors.

## Departures from the design
- **A photo stays in the library it was added to.** Someone put out of a library no longer sees their own photos there in their timeline; they can still open them, and `leftBehind` in a search lists them.
- **The log is never pruned.** `reset` in the feed is ready for when it is.
- **Memories have no nightly job and no table of their own days.** Computed on request they are right at once after an import, and the query seeks to each day in the timeline's index instead of reading the library.
- **Photos from before PXA3** get their town, folder and tags from the same daily run that puts older photos right (`renewOutdated`), a hundred a day for each tenant.
- **An archived photo, and a stack, are the library's**, not each person's: everyone in a shared library sees the same.
- **Shared links are in the control shard**, not the index shard (design §1): a visitor has only the key, and it has to find the tenant.
- **A link's key is shown once.** Only its hash is kept (design §1), so a list of links cannot show them again; `:renew` gives a new key.
- **A visitor's upload** goes to the album owner's own library, up to 1,000 for a link.
- **The change feed's `entity` column** takes a fixed list of words that SQLite cannot change in place, so partners, activities and links are written as `user` with the kind in the id. `apps/photos-worker/src/changes.ts` is the only place that knows.
- **Icons are for good, failures are not.** The design has one placeholder; here a refusal (`iconReason`) and a failed job are told apart, because only the second is worth running again.
- **A video preview is made only when needed**: up to a minute long, and not already H.264. Media Transformations bills by the second of output, and every browser plays H.264. Longer videos play from the original.
- **Derived files stay beside every copy of the original** (as PX-14 built), not only on the home connection.
- **`assets:inspect` is new.** It runs the same code and bindings on a file without storing it. It is how the corpus runs on stage, where no storage is connected.

## After the milestones
- **[#67](https://github.com/marvelvarghese/pixelroll/pull/67), with the large uploads:** what ends when someone leaves the workspace (PXA-8), and an icon for a fragmented MP4 (PXA-4). Nothing calls the first until membership-worker does, with the console.
- **[#68](https://github.com/marvelvarghese/pixelroll/pull/68):** a ticket for one file in an address, never the pass (PXA-7).
- **Seen on stage at 392d1ba, 2026-12-23:** `groups.mjs`, 82 checks over every group of the API, a pass in an address refused and tickets given only with the pass among them; `uploads.mjs`, 41 checks; all 204 sample files as expected, 201 with a thumbnail and 3 with the icon they should have, and none of the 407 files made of them says where, when or with what it was taken; the Immich conformance run.
- **Seen on prod:** only what is there without signing in. The health route answers, the photos routes refuse, an unknown link is not found, and the internal routes are closed.
- **Not seen anywhere but in the tests:** a real photo stored, shared, downloaded, replaced, restored or deleted, and a video played with a ticket, since stage and prod have no storage connected; several people or devices, since stage has one test user; the nightly runs doing their work; how many older photos are still to be read again.

## Known limits
- **A shared link does not fully hide when a photo was taken.** A photo's id is a ULID, which holds the time of its upload to the millisecond, and a phone that backs up by itself uploads soon after the photo is taken. Hiding details hides the stated date, the place and the camera, so the app and the docs must not promise that it hides "when". Ids without a time would be a change to every table, and are not planned.
- **Video previews made before PXA2** were not checked for a place or a date of their own. On stage Media Transformations left none in, so they are not made again.
- **A fragmented MP4 gets an icon**, and plays from the original. Media Transformations refuses it, with its number in the text of the error and not as a code; only that text is taken for a refusal (`refusal` in `apps/photos-worker/src/derive.ts`), and any other is tried again.

## Open and unverified
- **For the console (PXC):** the pages for albums, partners and links, and the public share page. PXA2's "in PixelRoll's web app" is proven through the API and the SDK until then. The page's address should carry the key after a `#`, so that it reaches no server log but ours.
- **Also for the console (PXC):** the pages for tags, stacks, memories, search, the map, the trash, folders and downloads.
- **Uploading a file that is in the trash** answers `duplicate` with the trashed photo (`trashedAt` is set) and does not restore it, so that a phone's backup does not undo a delete. An app where a person picks the file should offer to restore it (PXC, PXM).
- **A replaced photo's thumbnail (PXC, PXM):** thumbnails are kept by a browser for a day, so an app that hears of a change to a photo should ask for its pictures under a new address (`?v=` and anything that changed).
- **For the Immich server (PXK):** `SharedLinkResponseDto.key` can be answered only when a link is made or renewed.
- **The owner's: a removed person's own photos.** They stay on the workspace's storage, but PixelRoll no longer lets them in, so they cannot download them. Someone who connected storage of their own still has the files there, and can no longer manage that connection in PixelRoll. Whether they get a time to take their photos with them, and what becomes of a storage connection they made for others, is not decided. Until then a page that removes someone should say that they lose access at once.
- **The owner's: a real storage connection on stage**, first an empty one. Then the same corpus is uploaded to it, and all that is "not seen" above can be: sharing, downloading, replacing, the trash, and a video with a ticket, by ranges and for no other part.
- **Real iPhone files.** We may publish none, so HEIC, MOV and Live Photos are made with the same structures by `tests/media/corpus/generate.py`. A photo from a real iPhone, live and not, should be tried.
- **Found by Immich's own tests (PXK):** a Sony that keeps its time zone only in its maker note is still read as UTC (Nikon's is read), and JPEG XL is not taken.
- **RAW files with no preview** (some Android camera apps, some cinema cameras, Canon's HDR mode) get an icon: nothing here decodes sensor data (risk PXA-B).
- **Photos over 20 MB** use a smaller copy the camera put in the file, if there is one; the Images binding takes no more.
