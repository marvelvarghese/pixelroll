# Epic: pixelroll-mobile-app (PXN)

**Immich's app sends each file in one request, and Cloudflare refuses a request over 100 MB, so a long video cannot be backed up from a phone. This epic makes PixelRoll's own app for Android. It works the way people know from Google Photos, has everything PixelRoll can do, and backs up photos and videos of any size with the app closed. The design idea is that a file goes in pieces, straight to the person's storage where it can, and that a photo is called safe only when its copies are proven.**

For people who want their phone's photos on storage of their own and never want to think about it. The web app stays a full way to use PixelRoll beside it: one account, the same photos, the same names for things. The official Immich app keeps working too.

This epic follows the grand epic [`pixelroll-photos-hub`](../pixelroll-photos-hub/) (PX). It replaces the answer PXK-B in [`pixelroll-immich-server`](../pixelroll-immich-server/risks-and-open-questions.md).

## Status
| Field | Value |
|-------|-------|
| Status | In progress on `orun/PXN-mobile-app` |
| Cluster | **PXN** (PXN0–PXN5) |
| Owner(s) | `apps/android` · `apps/identity-worker` and `apps/web-console-next` for accounts |
| Builds on | Large uploads (PXU), the photos API and its change feed (PXA), copies and their health (PXP), the look The wall (PXD) |
| Changes | A phone app. On the server: deleting an account, sessions for phones, reporting and blocking for shared things |
| Decided by the owner, 2026-12-23 | (1) The app is called PixelRoll. (2) An app of our own, not made from Immich's: ideas may be learned, no code. (3) Native: Kotlin and Compose. (4) Android only, for Google Play; iPhone later. The iPhone app is now an epic of its own, [`pixelroll-iphone-app`](../pixelroll-iphone-app/) (PXJ). (5) The layout and gestures people know from Google Photos, in PixelRoll's own look. (6) In the end all that Google Photos and Immich do, and all of PixelRoll's settings. (7) Google Play's rules shape it from the start |
| Gate | Publishing, the signing key, the application id, costs and the licence of the app's code are the owner's |
| Shipped as | |

## Read order
1. `design.md`: how it works, what Android allows, what is out of scope
2. `features.md`: every feature of Google Photos and Immich, and where each stands
3. `play-compliance.md`: Google's rules, how each is met, and what is left
4. `implementation-plan.md`: the milestones and tasks
5. `risks-and-open-questions.md`: what could go wrong, and what needs the owner
6. `research.md`: what people complain about in other apps, and what phones do to work in the background
7. `sign-in-and-accounts.md`: sessions for phones and deleting an account, for review
8. `IMPLEMENTATION-STATUS.md`: what is built and what was measured
9. `look.md`: how both phone apps look and move, for PXN5 and PXJ

## Milestones at a glance
| Milestone | What it lands | Done when |
|---|---|---|
| PXN0: the spec | this doc set and the design | the owner has seen the design |
| PXN1: it backs up | the project, the backup, connecting storage | a 1 GB video arrives whole from a phone with the app closed, through cuts and a restart |
| PXN2: the first release | sign-in, the wall, viewing, what is safe, deleting an account | everything in "first" of `features.md` works on real phones |
| PXN3: together | albums, sharing, people, search, free up space, the rest of Settings | "next" of `features.md` |
| PXN4: Google Play | the checklist met, the closed test | anyone can install it |
| PXN5: as easy as the iPhone's | the new look, the card from the left, Sort by, Locked, search without a connection | it was tried on a real phone beside an iPhone |
