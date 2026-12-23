# pixelroll-immich-server (PXK): implementation status

As-built ≠ intent. This file records what actually shipped, and every place the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| PXK0: the spec | ✅ Shipped 2026-12-21, with the grand epic's PX0 | [#3](https://github.com/marvelvarghese/pixelroll/pull/3) |
| PXK1: virtual servers at full breadth | ⏳ Live on stage and prod since 2026-12-23, and checked on stage; not tried on a phone or with a real domain | [#62](https://github.com/marvelvarghese/pixelroll/pull/62) |
| PXK2: the Immich surface over the core | ⏳ Live on stage and prod since 2026-12-23, and checked on stage without photos; not tried on a phone | [#73](https://github.com/marvelvarghese/pixelroll/pull/73) |
| PXK3: sync and multi-device | ⏳ Live on stage and prod since 2026-12-23, and checked on stage without photos; not tried on two phones | [#73](https://github.com/marvelvarghese/pixelroll/pull/73) |
| PXK4: conformance, flags and version gate | ⏳ Live on stage and prod since 2026-12-23; the version message is not tried on a phone | [#73](https://github.com/marvelvarghese/pixelroll/pull/73) |
| PXK5: major upgrade playbook | ⏳ Written, and rehearsed without a release candidate | [#73](https://github.com/marvelvarghese/pixelroll/pull/73) |

## PXK1 as built
- **Several servers.** A workspace has up to 20. Its owners and admins make and change them; anyone else sees only the servers they may sign in to, and is told there is no other.
- **Libraries.** A manager puts on a server only libraries they are in. The gateway names the server's libraries on every call to the native API (`x-photos-libraries`), and photos-worker leaves everything else out: timelines, albums and their counts, comments, search, the map, the trash, the feed and files. So the scope is one rule in `packages/photos-db`, not a filter in each handler.
- **People.** A server is for everyone in the workspace, or for chosen people. This, and being in the workspace, is asked at sign-in and again on every request. Someone taken off a server loses their devices, app passwords and API keys there. If membership does not answer, the app gets 503, not 401, which would sign it out.
- **Someone who leaves the workspace** is refused at their next request. When membership-worker says so (`POST /v1/internal/organizations/{org}/members/{usr}:ended`), their devices, app passwords, keys and places on servers go too, so that a new invitation brings none of it back. membership-worker's call is the console epic's (PXC-12).
- **Pause, resume, delete, sign out** take effect at the next request, and are in the audit log (`immich.server.*`, `immich.session.*`, `immich.api_key.*`).
- **API keys** for each server, with Immich's permissions, through Immich's own `/api-keys` and the platform API. What each operation needs comes from the pinned spec (`packages/contracts/src/immich-operations.ts`) and is asked in one place.
- **Custom domains** through Cloudflare for SaaS, and `<slug>.<domain>` once servers have a domain. Both are off until configured.
- **The console:** Immich servers, a list and a page for each. People are shown by the name they gave. A library that is encrypted (PXP-13) is listed but cannot be chosen, because an Immich app could not show it. `tests/web-console-next/browser/immich.test.mjs` makes a server in the console and uses it as the app does.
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
`tests/immich-conformance/e2e` runs v4.0.1's API suite, unmodified, against the real gateway, photos-worker and storage-hub-worker on this machine, with SQLite and a bucket in memory. It stands in for sign-up, for making and deleting users, and for the suite's SQL and websocket. It makes the suite's three-letter link password one letter longer, because PixelRoll takes four or more.

| Group | Passed | Failed, and why |
|---|---|---|
| api-key, session, tag, stack | 43 of 43 | |
| album | 34 of 40 | 5: an album stays when its owner leaves the workspace; 1: only an owner renames an album |
| shared-link | 32 of 33 | a request without a Host header cannot reach a Worker |
| trash | 4 of 7 | external libraries are not in PixelRoll |
| download | 1 of 2 | two files of one name are "a.png" and "a (2).png", not "a+1.png" |
| map | 2 of 7 | towns are from a smaller list: Sydney, not its suburb Vaucluse |
| search | 61 of 67 | 4: the same list of towns; 1: place search covers only places you have photos in; 1: a motion photo's inner video is no item of its own |
| person | 16 of 16 | |
| asset | 31 of 56 | see "Different on purpose" and "Open" |
| jobs | 0 of 4 | PixelRoll's queue cannot be paused or emptied |
| server | 5 of 14 | Immich's product licence, its build facts and settings |

## PXK3 as built
- **What is sent:** people, one's own photos and their details, stacks, partners and their photos, albums with their people and photos, memories, and the app's settings. The people in photos and their faces come from each library's own feed (PXK-12). Text in photos, edits and per-photo app data are asked for by the app and answered with nothing.
- **One place for a device, not one for each type.** The app acknowledges the last line of each run of one type. Data lines carry an acknowledgment that means nothing; after each piece comes a `SyncAckV1` with the new place in the native change feed. So a broken connection costs at most one piece.
- **A stream the device has not had is sent whole**, in pieces of 2,000 photos, and then followed from where the feed was when that began.
- **A phone starts again** (`SyncResetV1`) when its server's libraries change, or a partner comes or goes: what a person may not see any more leaves the phone.
- **A phone's own pictures are safe.** Told `AssetDeleteV1`, an Android app that manages the gallery trashes the phone's copy. It is sent only for a photo from a library that nobody else adds to, deleted for good. Everything else that goes is a `PartnerAssetDeleteV1`, which only forgets it.
- **A library shared by two people** is in the app's timeline as a partner's photos are, because the app shows one's own and partners' photos only. They are still their owner's, so the app offers no changes to them.
- **Tested with simulated phones** that keep what they are sent as the app's own code does, and fail on a line about something they do not know. Two people and three phones made random changes, with syncs and broken connections in between; more than 100 such runs ended with each phone the same as the API. Six run with the tests.
- **Schema:** `photos_control_064`.

## PXK4 as built
- **Immich's whole e2e suite runs in CI** (PXK-11), on pull requests that touch what is behind it and on `main`: 230 tests pass, 166 fail for a reason in `expected.json`, and one that fails without a reason, or passes with one, fails the run.
- **What a server says it can do** (PXK-12) is worked out on each request: people and text in photos when a model for them is connected to one of its libraries, and works; the map when a map style is configured; smart search never, because it is not built. A person's preferences follow their own libraries.
- **People and faces** are the AI epic's (PXI-10), moved onto this gateway's one gate for sessions, keys and links. People and text in photos are now part of the native search (`personIds`, `textInPhoto`), so they go together with every other filter, and with statistics and the timeline. They are known only to members of the library: not to a partner, to someone who sees one album, or to a visitor with a link.
- **Who is in a locked photo** is told to its owner alone, in the sync stream too: locking a photo takes its faces, and whoever is only in it, off everyone else's phone (PXI4).
- **An app of another major** (PXK-13) is told so where the app shows it. On the sign-in page the app only shows its own warning, which comes when the server is two majors behind it, or ahead of it; so an app that is ahead is told a version two behind its own. After that, everything but backing up answers 400 with a sentence the app shows. It is never signed out, which would empty it. `ALSO_APP_MAJORS` lets a major in without a change to the code.
- **A shared link** made without saying so shows metadata and lets people download, as the pinned API says. One that hides metadata gives no downloads, also when it is changed later: Immich ties the two only when a link is made, PixelRoll always (PXA2).

## PXK5 as built
- **[The playbook](upgrade-playbook.md)**, and the tools it uses: `compare.mjs` says what another release changes for this gateway, `checkout.mjs` fetches any release, `contracts.mjs` writes again what is kept of Immich's API description. CI checks that the last is up to date.
- **The rehearsal** was against Immich's `main` two days after v4.0.1, because no newer release candidate exists. Its findings are in the playbook. One was a real problem and is fixed: the next app throws away photos in a shared library by someone who has left it.

## Different on purpose
- **An app one major ahead keeps backing up.** The design refuses it altogether. Phones update apps by themselves, and photos that silently stop being copied are worse than screens that say why. Immich itself lets its app be one major ahead of its server; PixelRoll does so only after it was tried.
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
- **PXK2 to PXK5 are one pull request**, where the plan has one for each task: they share the sync, people and search code, and a part of them alone had never run.
- **A new shared link with the placeholder for a password** (the dots a link's own password is shown as) is refused. Immich would take the dots as the password.

### What a real phone showed
The owner's iPhone (app v4.0.0) could not sign in to PXK1: nothing answered at `/s/<slug>/.well-known/immich`, so the app left `/api` out. Our checks had always added it. The app's code was then read for other addresses and headers that our checks supplied and the app does not:
- **Links shared from the app** left out `/s/<slug>`, because the server's config named no address of its own. It does now (`externalDomain`).
- **An address typed with http://** is answered with https, which the app then keeps.
- The app is known by a cookie for the whole host, and its widgets by the session in the address. Both worked, and are tested now: `immich-address.test.ts` goes from the typed address to a shared link and adds nothing by itself, and `run.mjs` does so on stage.

## Open and unverified
- **On stage** the real gateway was walked as the app does it, from the typed address and with its cookie only: an album made, renamed, commented on and synced once; a link opened by its key and by its words, one asking for its password, one closed when deleted; the version answers. The test person there has no storage and no photos, so photos, their pictures, faces, the map and places have run only on this machine. On prod nobody has signed in to a server yet.
- **"A second user sees the shared album in the app and comments"** is the owner's to try on two phones.
- **PXK3's "two phones stay in sync"** is shown with simulated phones only. The owner's to try: the pinned app on two phones, and a first sync of a large library. A Worker can make about a thousand calls in one request, so a library of several hundred thousand photos takes more than one sync.
- **For the photos API (PXA):** the time zone in Sony's maker notes is not read, so those photos can be hours off.
- **People by hand:** marking a face the models missed, and removing one (`POST` and `DELETE /faces`), are not built. The people in one photo are told only on its own page, not in lists (`withPeople`).
- **The app shows a person's own photos only** on their page; photos of them that someone else added to a shared library are in PixelRoll's web app.
- **The playbook with a real release candidate** of the next major: when there is one.
- **"Open in browser"** in the app leads to a page the gateway does not have, `/s/<slug>/photos/<id>`: Immich's web app is not there. PixelRoll's console shows the photo.
- **After signing out** the app keeps only the host of the address, so the whole of it has to be typed again, unless the server has a hostname of its own. The console says so.
- **The version message** has been checked against the app's code, not on a phone with a newer app: there is none yet.
- **The owner's:** the app on a phone against two servers; Cloudflare for SaaS (a zone with nothing else on it, a token, the CNAME target; see `docs/self-host/`) and a first real domain. The code was tested against a fake made from Cloudflare's documentation.
- On stage the check has one person and no photos, so "over different libraries" is proven by the tests, with the real workers on SQLite.
