# pixelroll-import (PXM) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| PXM0 — the spec | ✅ Shipped with PX0 | [#3](https://github.com/marvelvarghese/pixelroll/pull/3) |
| PXM1 — Adopt existing folders | Live on stage and prod; no real import there yet: 10,000 photos on a real Drive are the owner's to try (below) | [#74](https://github.com/marvelvarghese/pixelroll/pull/74) |
| PXM2 — Immich server import | Live on stage and prod; tried against a real Immich 4.0.1 on a developer's machine, not yet from stage (below) | [#74](https://github.com/marvelvarghese/pixelroll/pull/74) |
| PXM3 — Google Takeout and Picker | Live on stage and prod; no Takeout of a real account tried, and the Picker is off until Google's client is set (below) | [#74](https://github.com/marvelvarghese/pixelroll/pull/74) |

## As built
- **PXM-1, adopting a folder.** `POST …/photos/libraries/{lib}/imports` with a connection and a folder. The file index says what is there; each photo and video is read once, to its end, for its hashes, and becomes a photo whose first copy is that file. Placement then makes the other copies its policy wants. Nothing on the connection is moved, renamed or changed; thumbnails go under `.photos/`, or on other storage where the connection only reads.
- **PXM-1, whose file it is.** `photos_adopted_file` names every file taken in this way. Deleting the photo for good, emptying the trash, replacing its file, draining, rebalancing, repairing, changed roles and undoing all leave it where it is; `assets:delete`, `trash:empty` and a replace say how many, if any (`filesLeft`). It moves only when a person moves that file themselves, and it is theirs in the new place too.
- **PXM-1, stopping and going on.** `:cancel`, `:resume`, `:undo` (what was added goes to the trash). Tested by killing the import before and after each of its database calls and requests: it always ended with each file one photo and every file as it was.
- **PXM-2, the server and its key.** `GET …/photos/imports/sources` describes what can be imported from; `…/imports:check` asks a server its version, whose key it is, what the key lacks and how much is there. The address must be https to a public host name, is checked before every call, and a redirect is not followed. The key is with integrations-worker, encrypted, in a table of its own; it is erased when the import is done or undone, or a month after it stopped.
- **PXM-3, an Immich server.** The key owner's timeline and archive, albums, tags, named people, favourites, live photos, and the dates, places, descriptions and stars that differ from what the file says; those are kept as a person's own changes, so processing a photo again does not undo them. A file here already is known by its SHA-1 and not fetched. Files over 16 MB go through a large upload and are taken up where they were cut off. Run again, an import fills the album it made before.
- **PXM-3, other people's photos.** Those in the key owner's albums are listed as `not_yours`, unless the person asks for shared albums. A photo the server describes in a way that cannot be read is listed as `damaged`, or counted with the other files when it has no id, and the rest comes. Locked photos are not seen by any key, and the server's trash is left alone.
- **PXM-4, a Google Takeout.** The ZIPs of an export in a folder on a connection, read by range where they are and left as they are. Lists of files are read from all of them first, so a photo, its sidecar and its album may each be in another ZIP. Dates, places, descriptions, favourites, archive, people (as tags) and albums come from the sidecars, under every name Google is known to give them. Locked photos stay locked; those in Google's trash stay behind. A photo that is in a year's folder and in albums comes once.
- **PXM-4, archives nobody should trust.** A name in a ZIP is never a place to write to; every offset and size is checked against the archive; a file is unpacked no further than its stated size, and one up to 16 MB must match its checksum. A bad file or ZIP is listed as `damaged` and the rest goes on; one entry that cannot be true does not spoil its archive, and no room is made for a size before it is found plausible.
- **PXM-4, several exports in one folder.** They are kept apart by the time Google puts in their ZIPs' names, or, for renamed ZIPs, by those names. Two files of one name with other contents are two photos. A sidecar that could belong to either goes to neither. One limit: of two exports whose ZIPs were renamed, where one has only the photo and the other only a sidecar of that name, the two are put together, because one export in two ZIPs looks the same. Albums of the same title become one album. A folder of more than 60,000 files is gone through in pieces, cut where a photo and its sidecar are not separated.
- **PXM-5, choosing in Google Photos.** `…/imports:connect` sends the person to Google; the import then opens a selection, waits for the choice, and copies what was chosen. Only the person who signed in can use the sign-in, for one import, and it is erased when that ends. A photo is known by Google's id for it, so choosing it again adds nothing. Without a Google client it answers `provider_not_configured`.
- **Encrypted libraries (PXP-13).** They take only files an app encrypted, so an import into one is refused (`encryption_required`) before anything is read: at the start, when it is resumed and at each step. A library that becomes encrypted while a file is on its way keeps nothing of that file, and the import stops.
- **Placement's deletes leave a person's file alone.** `noteMadeStatement` with `originals`, by which `erase(…, { unwanted: true })` takes back a photo that should not have been taken, passes over files in `photos_adopted_file`, as `trashOriginals`, `removal.ts` and the hub's delete do.
- **A request about some libraries only** (an Immich server's, PXK-1) sees and changes only the imports into those.
- **PXM-1, not in the way.** Reads go at background pace, and an import waits while 200 photos of the library are still to be processed.

- **The console's pages.** Import, under Manage: what can be imported from, the form each source needs, how an import stands, and every file that was left out with why. Encrypted libraries are not offered; what was chosen in Google for a library that takes no photos any more is not put in another.

## How it was tested
The pages were used in a real browser against the real Workers' code: a folder, a Takeout, an Immich server and a Google Photos selection, the last two with stand-ins for the other side (`tests/web-console-next/browser/import.test.mjs`).

On SQLite with both real Workers, their Durable Objects and the Workflow's steps, against S3 servers in memory. Each protection of the person's file was switched off in turn to see a test fail.

The Immich import was also run against a real Immich 4.0.1 with 49 generated photos and videos (albums, a shared album, a live photo, archive, a favourite, tags, a named person, edited dates and places, a 59 MB video, a locked and a trashed photo): every one that should come came, each with two copies, and a second run added nothing. The suite uses a stand-in that answers as that server did.

The Takeout import was run on archives made for the tests (split, ZIP64, hostile, cut short) and on one of 1,500 photos written by another ZIP library. No export of a real Google account was at hand: the sidecar names are from public descriptions of them.

## Seen on stage and prod
After #74 (main `62a5101`, 23 December 2026). The test workspace on stage has no storage, so no import has run there; none was tried on prod.

- **Both:** the deploy's logs show photos-index 070, 071 and 072 applied on each of the four index shards, platform 280 applied, and photos-worker bound to its Workflow (`pixelroll-import-stage`, `pixelroll-import-prod`). Without a session every import route asked answers 401.
- **Stage, as the test user** (`tests/photos-worker/stage/imports.mjs`): the four sources are listed; wrong bodies, unknown libraries, connections and imports, and an import without storage are refused, and nothing of them stays; private, local and malformed server addresses are refused before any call; a site that is no Immich server is told apart, without repeating the key; the Picker says that it is not set up.
- **Stage, in a browser:** the Import page opens from its place under Manage, says that storage is needed first, and shows the refusals of a wrong server address and of the Picker.

## Open for the owner
- **PXM1: a real Drive.** Needs the OAuth app of PXH-4 with `full` access. Adopt a folder of 10,000 photos, see them in the timeline, and see in Drive that the originals are where they were.

- **PXM2: a server of your own on stage.** Needs a storage connection there, and an Immich server that the internet can reach. Import it, and compare albums, favourites and dates.

- **PXM3: a real Takeout.** Export a test account's Google Photos as ZIP files into a folder on a connection, import it, and compare dates and albums.

- **PXM-5: Google's Photos Picker on stage and prod.** In Google Cloud enable the Google Photos Picker API and register a Web application OAuth client, not the one for Drive, with the redirect URIs `https://pixelroll-api-edge-stage.cookpool.workers.dev/ingress/google-photos/callback` and `https://pixelroll-api-edge-prod.cookpool.workers.dev/ingress/google-photos/callback` and the scope `photospicker.mediaitems.readonly`. Set `GOOGLE_PHOTOS_CLIENT_ID` and `GOOGLE_PHOTOS_CLIENT_SECRET` with `--env stage` and `--env prod`, and redeploy integrations-worker. Then choose a few photos and a long video. Nothing of this has met the real API: check above all whether a large video can be fetched in ranges and says how long it is.

## Departures from the design
- **What the Picker leaves out.** Google removes the place from a photo's file and converts videos, and says nothing of albums or of a motion photo's video. The console says so and points to a Takeout.
- **A large file in a Takeout is not checked against its ZIP's checksum**, only its size: it goes straight through, and a cut-off one goes on in the middle.
- **`.tgz` exports are not read**, because a compressed tar cannot be read by range.
- **People come as tags** (`People/Ann`). A person here is made of faces a model in this workspace found; faces found by another server cannot be compared with them.
- **Undoing leaves the albums and tags an import made**, without its photos until those are taken back from the trash. The page says so before it is done: by then other photos may be in them.
- **What was granted elsewhere stays there.** PixelRoll erases a Google sign-in or an Immich key at the end; Google goes on listing PixelRoll as a connected app, and Immich the key, until the person removes them there. The import page says so.
- **Photos in Immich's locked folder stay behind.** Its API shows them to no key.
- **A Workflow instance does twelve steps and hands over to a new one.** One instance may make 10,000 requests.
- **An import is its starter's alone.** The design does not say who sees one. It shows the names of files in someone's storage.
- **An adopted file is never locked** (Object Lock), because its owner could not delete it any more. A photo whose only copy in the rule's pool is the adopted file has no lock.
- **Undo is by way of the trash**, so that it can itself be undone.
- **A deleted photo's file can be taken in again**: starting a new import of the folder brings it back.

## Left for later
- **Bringing people over as people.** Now they come as tags. With the faces of PXI-10 in place, a named person of an Immich server could be matched to the faces found here by where they are in a photo.
