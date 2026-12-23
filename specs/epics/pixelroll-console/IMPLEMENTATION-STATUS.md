# pixelroll-console (PXC) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| PXC0 — the spec | ✅ Shipped with PX0 | [#3](https://github.com/marvelvarghese/pixelroll/pull/3) |
| PXC1 — Storage pages (PXC-1 to PXC-3) | ⚠️ Shipped 2026-12-23, on stage and prod; a real connection is the owner's (below) | [#69](https://github.com/marvelvarghese/pixelroll/pull/69) |
| PXC2 — Library and policy pages (PXC-4 to PXC-6) | ⚠️ Shipped 2026-12-23, on stage and prod; not seen with real storage | [#69](https://github.com/marvelvarghese/pixelroll/pull/69) |
| PXC-12 — People, invitations, going between workspaces | ⚠️ Shipped 2026-12-23, on stage and prod; removing somebody not seen there (below) | [#69](https://github.com/marvelvarghese/pixelroll/pull/69) |
| PXC3 — Photos web app (PXC-7 to PXC-9) | ⚠️ Shipped 2026-12-23, on stage and prod; not seen with real photos. PXC-9 (large files in pieces, camera folders) comes with the next pull request | [#69](https://github.com/marvelvarghese/pixelroll/pull/69) |
| PXC4 — Accessibility and states (PXC-10, PXC-11) | ⚠️ Shipped 2026-12-23, on stage and prod; no screen reader was used | [#69](https://github.com/marvelvarghese/pixelroll/pull/69) |
| Pages for encryption, locks and shards (PXP5) | Not begun; their API is still being settled | |

## As built
- **Storage.** The page leads with how many photos are down to their last copy, the same number the API gives. Under it each connection, adding one by signing in or with keys, pools, repairs, scrubs and rebalancing. A connection's own page has its health, its settings, signing in again, emptying it and how far that is, removing it, and its trash. A second connection that may be the same place as another asks before it is added.
- **Libraries and policies.** Each person's library, who else sees it, where its photos go, and AI, which only its owner turns on. The policy editor shows what a policy would do to real photos before it is saved. Someone who saves over another person's change is told, and keeps their own.
- **Photos.** Timeline, favourites, archive, locked, trash, memories, search, albums, albums with others, links and partners. An open photo lists each copy with its connection and when it was last checked. Acts work on one photo or many, and moving to the trash has Undo. A file sent again that is in the trash offers to restore it.
- **A shared link** (`/share`) opens without an account. Its secret stays in the part of the address after `#`, which browsers do not send.
- **People.** Owners and admins make a link that lets in one person, once, for 7 days. The person sees the workspace, their role and the account they are in before they say yes. Someone in more than one workspace goes between them in the sidebar. Removing someone, or leaving, says first what ends; it ends at once and deletes no photo.
- **Uploads** go on while one moves between pages, three at a time, and say what happened to each file. A file over 32 MB goes in pieces through `packages/upload-client`, straight to the storage where that lets a web page in. One that was cut off is listed above the timeline: the person chooses the file again, as a page may not open it by itself, and it goes on from where it was. Giving one up leaves nothing on the storage.
- **Camera folders** are set up on a connection's page, for videos the Immich app cannot send.

## How it was tested
- Unit tests in `tests/web-console-next/src`, and for the Workers in `tests/{membership-worker,api-edge,policy-engine,db,config-worker}`.
- **In a browser**, `tests/web-console-next/browser`: 61 tests on a production build of the console against the real edge, membership, photos and storage Workers on SQLite, with S3 servers in memory. They cover storage, libraries, photos, sharing, people and uploads; each list page empty, loading, failing, partly failing and without permission; and axe on every new page, light and dark, wide and at phone width, with no fault of any severity. How to run them is in `tests/web-console-next/docs/runbook.md`.
- **50,000 photos**, production build, headless Chromium: a frame took 17 ms in the middle and none over 50 ms while scrolling; with the processor slowed four times, 16 to 23 ms. A jump across nine years reads one page, in 0.2 to 1 second.
- Every page was looked at in light and dark, wide and at phone width.

- **A 100 MB file** was cut off after its first piece by closing the tab, and went on from there in a new one.

## Seen on stage and prod (#69, main 1124924, 2026-12-23)
- **Logout ends the session on the server.** On stage, against the real identity Worker: the old session answers 401, from the API and from the menu in a browser, and another session of the same person goes on (`tests/web-console-next/stage/people.mjs`).
- **An invitation, with one person,** on stage: made, listed without its secret, looked at, cancelled, and then it opens nothing. What the Solo profile keeps closed still answers 404.
- **All 19 pages of a workspace** open on stage, signed in, without an error in the page or a failed request. There is no storage there, so these are mostly the empty states.
- **The Free plan's six people** are in the test user's workspace on stage, which had the plan before the migration.
- **On prod**, only what is there without signing in: the sign-in page, an invitation and a shared link that do not work and say so, and the API refusing whoever is not signed in.
- **The sign-in page was drawn for the wrong environment first:** for a moment prod said "target: stage" and offered a field for a token. That was so before #69 too. It is fixed with PXC-9.

## Not verified
- **Sending straight to a bucket from a real browser.** It needs a CORS rule on the bucket. Here the pieces went through PixelRoll.
- **The browser tests do not run in CI.** They need a built console and a browser, which the lanes for tests do not have. Until they do, they are run by hand before a pull request.
- **No real provider.** Everything above ran against servers in memory.
- **axe finds part of what WCAG 2.2 AA asks.** Keyboard and focus were tested for the grid, the viewer and the dialogs. No screen reader was used.
- **Ending access through real bindings.** Membership tells photos and the Immich gateway that someone is gone; that was tested with both in one process, not between deployed Workers. It takes a second person on stage, made for the test, as it cannot be undone.

## Open for the owner
- **A second test user on stage,** to see that removing somebody ends their access between the deployed Workers. The check is written: `people.mjs` with `GUEST_EMAIL`.
- **Workspaces with five people instead of six.** One that was made on 2026-12-23 between the migration and the new billing Worker, some minutes, has five. Nobody looked in the databases for such a one.
- **PXC1 and PXC3 on stage.** Stage has no storage connection. With one: add it from the page, upload, browse and share from the browser, and see each copy listed with its connection and last check.
- **Time to download after leaving.** There is none now, and no read-only time either. Before leaving, a person is pointed to their library's page, which downloads everything in it; whoever removes somebody is told to let them do that first. A grace period could be added later. The library itself stays on the workspace's storage.
- **A real screen reader** on the timeline, the viewer and the invitation page.

## Found by review before it shipped
Two readers who had not written it, one for who can see and do what and one for bugs in the pages. What they found is fixed, with tests for the first four and for the lists and uploads.

- **One link could let in several people** who used it in the same millisecond. Now the first statement of the batch takes the invitation, and the others go by that request's own id.
- **A role given at the moment somebody was removed** left them with access and out of the list. Who may do what is asked again inside the write, and a role counts only for a member.
- **Several invitations made at once** went past the plan's number of people.
- **A failed read could skip ending what a returning person shared.** They now wait.
- **A bulk act that failed half way** said nothing had happened. It says what was done, and the rest stays chosen.
- **New photos of a long month did not show** after others of it had been read.
- **Cancelled uploads went on**, and an album that did not take its photos said so for one of them only.
- **Numbers that could not be counted** were shown as 0. The API now answers null, and the pages say that it could not be checked.
- **Late answers** could reopen the viewer, bring back a selection, or post a comment on the next photo.

The password of a shared link opened a pass that stood in the address of its videos and downloads. Now each of those has a ticket for that one file, good for minutes (PXA-7), and the pass goes in a header only. The link's own key is in those addresses still; the page sends no referrer.

## Departures from the design
- **The photos web app is part of the console, not an app of its own.** The plan left it open. An own app would need its own address, sign-in for that address (the session belongs to one origin), entries in the edge's CORS and sign-in lists, and another deploy lane, and would share almost every component. The pages are a route group; the two that need no workspace, `/share` and `/join`, are outside it.
- **People and invitations are new (PXC-12).** The owner asked for families and groups. The Solo profile stays on: only the routes for members and invitations opened, and projects, metering, API keys, webhooks and integrations still answer 404. `specs/profiles/solo-m0.md` has the details.
- **The Free plan lets in six people, not five.** The owner decided. Migration `260_billing_free_six_people` changes workspaces that have the plan already; overrides, other plans and other numbers stay. A workspace made after the migration ran and before the new billing Worker is live gets five (open, above).
- **No email is sent for an invitation.** Whoever invites passes the link on. The answer that makes it has the secret once, only under the Solo profile, and is not stored anywhere.
- **A place is a name in a list, not a dot on a map.** A map would send where people's private photos were taken to whoever serves its tiles.
- **The grid is square.** The height of the whole timeline then follows from the number of photos in each month, so it is right before a photo has loaded and the scroll bar does not jump.
- **A video is read whole before it plays.** The browser cannot send the session's token with the partial requests its player makes, and a token in an address would end up in logs. Over 60 MB it asks first.
- **No pages for people and faces**, which belong to the AI epic (PXI), and nothing about smart search, which is paused.
- **The edge's limits went up**: 3,000 reads of photos a minute for each session, as a screen of thumbnails is a hundred of them, and separate, low limits for trying invitations.
- **Files up to 32 MB show no progress of their own**, as a browser does not tell how much of a request it has sent. The number of files does.
- **A person has one library** in the pages. The API allows more.
