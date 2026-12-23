# pixelroll-immich-server (PXK): implementation status

As-built ≠ intent. This file records what actually shipped, and every place the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| PXK0: the spec | ✅ Shipped 2026-12-21, with the grand epic's PX0 | [#3](https://github.com/marvelvarghese/pixelroll/pull/3) |
| PXK1: virtual servers at full breadth | ⏳ Built; not deployed yet | this PR |
| PXK2: the Immich surface over the core | ⏳ Built; not deployed yet | |
| PXK3: sync and multi-device | ⏳ Built; not deployed yet | |
| PXK4: conformance, flags and version gate | | |
| PXK5: major upgrade playbook | | |

## PXK1 as built
- **Several servers.** A workspace has up to 20. Its owners and admins make and change them; anyone else sees only the servers they may sign in to, and is told there is no other.
- **Libraries.** A manager puts on a server only libraries they are in. The gateway names the server's libraries on every call to the native API (`x-photos-libraries`), and photos-worker leaves everything else out: timelines, albums and their counts, comments, search, the map, the trash, the feed and files. So the scope is one rule in `packages/photos-db`, not a filter in each handler.
- **People.** A server is for everyone in the workspace, or for chosen people. This, and being in the workspace, is asked at sign-in and again on every request. Someone taken off a server loses their devices, app passwords and API keys there. If membership does not answer, the app gets 503, not 401, which would sign it out.
- **Pause, resume, delete, sign out** take effect at the next request, and are in the audit log (`immich.server.*`, `immich.session.*`, `immich.api_key.*`).
- **API keys** for each server, with Immich's permissions, through Immich's own `/api-keys` and the platform API. What each operation needs comes from the pinned spec (`packages/contracts/src/immich-operations.ts`) and is asked in one place.
- **Custom domains** through Cloudflare for SaaS, and `<slug>.<domain>` once servers have a domain. Both are off until configured.
- **The console:** Immich servers, a list and a page for each.
- **Schema:** `photos_control_060` to `062`.

## PXK2 as built
Each group is translated onto the native API; nothing keeps a second copy of anything.
- **Albums, people, comments and likes, partners.** The people of a server are those who have signed in to it.
- **Shared links.** A link is PixelRoll's own. Its visitors can use the Immich API with `key` or `slug` where v4.0.1 lets them, and `/share/<key>` and `/s/<words>` are plain pages that work without scripts. A visitor's link must be of this server's workspace, made by someone who may still use the server, and shows only the server's libraries. PixelRoll keeps only a key's hash; the app lists links with their keys, so the key of a link made in the app is kept encrypted (`photos_control_063`, `IMMICH_LINKS_KEY`, made at the first deploy).
- **Tags, stacks, memories.** A stack over two servers' libraries shows each server only its own part.
- **Search, the map, the timeline, statistics.** Both of Immich's ways to ask are read: flat fields, which its app sends, and the newer `filter`, where the native search can say the same.
- **The trash, downloads, folders, changes to photos.**
- **Queues, statistics and storage** for an admin of the server: how much each person has there, never what.
- **Live photos.** The video inside a Google or Samsung motion photo is played through an id made from the photo's own.

### Immich's own e2e suite
`tests/immich-conformance/e2e` runs v4.0.1's API suite, unmodified, against the real gateway, photos-worker and storage-hub-worker on this machine, with SQLite and a bucket in memory. It stands in for sign-up, for making and deleting users, for making a person (AI epic), and for the suite's SQL and websocket. It makes the suite's three-letter link password one letter longer, because PixelRoll takes four or more.

| Group | Passed | Failed, and why |
|---|---|---|
| api-key, session, tag, stack | 43 of 43 | |
| album | 34 of 40 | 5: an album stays when its owner leaves the workspace; 1: only an owner renames an album |
| shared-link | 32 of 33 | a request without a Host header cannot reach a Worker |
| trash | 4 of 7 | external libraries are not in PixelRoll |
| download | 1 of 2 | two files of one name are "a.png" and "a (2).png", not "a+1.png" |
| map | 2 of 7 | towns are from a smaller list: Sydney, not its suburb Vaucluse |
| search | 61 of 67 | 4: the same list of towns; 1: place search covers only places you have photos in; 1: a motion photo's inner video is no item of its own |
| asset | 29 of 55 | see "Different on purpose" and "Open" |
| jobs | 0 of 4 | PixelRoll's queue cannot be paused or emptied |
| server | 5 of 14 | Immich's product licence, its build facts and settings |

## PXK3 as built
- **What is sent:** people, one's own photos and their details, stacks, partners and their photos, albums with their people and photos, memories, and the app's settings. People and faces, text in photos, edits and per-photo app data are asked for by the app and answered with nothing.
- **One place for a device, not one for each type.** The app acknowledges the last line of each run of one type. Data lines carry an acknowledgment that means nothing; after each piece comes a `SyncAckV1` with the new place in the native change feed. So a broken connection costs at most one piece.
- **A stream the device has not had is sent whole**, in pieces of 2,000 photos, and then followed from where the feed was when that began.
- **A phone starts again** (`SyncResetV1`) when its server's libraries change, or a partner comes or goes: what a person may not see any more leaves the phone.
- **A phone's own pictures are safe.** Told `AssetDeleteV1`, an Android app that manages the gallery trashes the phone's copy. It is sent only for a photo from a library that nobody else adds to, deleted for good. Everything else that goes is a `PartnerAssetDeleteV1`, which only forgets it.
- **A library shared by two people** is in the app's timeline as a partner's photos are, because the app shows one's own and partners' photos only. They are still their owner's, so the app offers no changes to them.
- **Tested with simulated phones** that keep what they are sent as the app's own code does, and fail on a line about something they do not know. Two people and three phones made random changes, with syncs and broken connections in between; more than 100 such runs ended with each phone the same as the API. Six run with the tests.
- **Schema:** `photos_control_064`.

## Different on purpose
- **Who may do what follows PixelRoll:** only its owner renames an album; whoever cannot see a photo is told the same as if there were none.
- **Someone who left:** their albums stay for the people on them. Their shared links stop.
- **Memories** are worked out from dates, so the app cannot make one or choose its photos.
- **Live photos** are paired when uploaded; the app cannot pair or part them later.
- **Stars** are 1 to 5; there is no "rejected" (-1).
- **The locked folder** is not in the app: it needs a PIN, which no task of this epic builds. A locked photo is in no answer to the app, and the app cannot lock one.
- **A shared link** made in the console is listed without its key, which nobody has any more. A visitor who adds a photo is not told which photo it became.
- **Months in the timeline** are UTC's, as in the native API.
- **No quotas, external libraries, JPEG XL**, or changes to PixelRoll's queues.

## Departures from the design
- **Everyone or chosen people.** The design has a list of members only. Servers from PX4 let everyone in, and go on doing so.
- **Someone in none of a server's libraries gets their own put on it**, for themselves alone, when they make an app password or sign in. Otherwise they could sign in and have nowhere to back up to.
- **Changing servers is an owner's or admin's**, as designed; PX4 let any member do it.
- **Sync places are in the control shard**, beside the session they end with; the design has them in the index shard.
- **`server_paused`** is answered where the platform API is asked to sign someone in to a paused server; the app gets 503.
- **Errors on the Immich surface are `{ message }`**, as the pinned release answers. PX4 answered an older shape.
- **An API key's `updatedAt`** is when it was made.

## Open and unverified
- **PXK2 has run only on this machine:** no stage server, no phone, and the local image service returns no real pictures. "A second user sees the shared album in the app and comments" is the owner's to try on two phones.
- **PXK3's "two phones stay in sync"** is shown with simulated phones only. The owner's to try: the pinned app on two phones, and a first sync of a large library. A Worker can make about a thousand calls in one request, so a library of several hundred thousand photos takes more than one sync.
- **For the photos API (PXA):** a capture time loses its fraction of a second, and the time zone in Nikon's and Sony's maker notes is not read, so those photos can be hours off. Both came out of Immich's asset tests.
- **The owner's:** the app on a phone against two servers; Cloudflare for SaaS (a zone with nothing else on it, a token, the CNAME target; see `docs/self-host/`) and a first real domain. The code was tested against a fake made from Cloudflare's documentation.
- **For the console (PXC):** people who have not signed in to a server are listed by their id. The workspace's member list has no names or addresses to show.
- On stage the check has one person and no photos, so "over different libraries" is proven by the tests, with the real workers on SQLite.
