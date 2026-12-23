# Epic: pixelroll-mobile-app (PXN)

**Immich's app sends each file in one request, and Cloudflare refuses a request over 100 MB, so a long video cannot be backed up from a phone. This epic makes PixelRoll's own phone app, for the Google Play Store first. The design idea is that a file goes in pieces, straight to the person's storage where it can, and that the app calls a photo safe only when PixelRoll has proven its copies.**

People who want their phone's photos and long videos kept on storage of their own, without setting up anything else. The official Immich app keeps working with PixelRoll as it does now, and nothing is proposed to the Immich project.

This epic follows the grand epic [`pixelroll-photos-hub`](../pixelroll-photos-hub/) (PX). It replaces the answer PXK-B in [`pixelroll-immich-server`](../pixelroll-immich-server/risks-and-open-questions.md).

## Status
| Field | Value |
|-------|-------|
| Status | A plan. Waits for the owner's choice (PXN-A): A, start from Immich's app, or B, an app of our own. B is recommended |
| Cluster | **PXN** (PXN0–PXN4) |
| Owner(s) | `apps/mobile` (proposed, B) · `apps/identity-worker` · `apps/web-console-next` for deleting an account |
| Builds on | Large uploads (PXU), the photos API and its change feed (PXA), copies and their health (PXP), the look The wall (PXD) |
| Changes | A phone app. On the server: deleting an account, and sessions for phones that do not end after 30 days |
| Decided | (1) The app is called PixelRoll. (2) Android on the Play Store comes first. (3) No change is proposed to Immich. All three by the owner, 2026-12-23 |
| Gate | Nothing of the app is built before the choice. PXN1 is the same for both |
| Shipped as | |

## Read order
1. `design.md`: the two ways, the first version, how backup works, what the Play Store asks
2. `implementation-plan.md`: the milestones and what "done" means for each
3. `risks-and-open-questions.md`: what could go wrong, what is open, and what needs the owner
4. `IMPLEMENTATION-STATUS.md`: what shipped, and what was tried while planning

## Milestones at a glance
| Milestone | What it lands | Depends on the choice | Done when |
|---|---|---|---|
| PXN0: the spec | this doc set and a sketch | no | the owner has chosen |
| PXN1: the server is ready | deleting an account, sessions for phones | no | a person deletes their account in the console; a phone stays signed in while it is used |
| PXN2: it backs up | the app, sign-in, folders, uploads in pieces | **yes** | a 4 GB video arrives from a phone, across cuts and a restart |
| PXN3: it shows | timeline, viewing, what is safe | **yes** | everything backed up can be seen, and the app never calls a photo safe that is not |
| PXN4: the Play Store | tests on real phones, the listing, the closed test | no | anyone can install it from the Play Store |
