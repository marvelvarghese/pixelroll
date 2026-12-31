# Epic: pixelroll-iphone-app (PXJ)

**PixelRoll has an app for Android and none for the iPhone. This epic makes one, in Swift: a photos app first, as easy as the iPhone's own, that needs no account and no connection, and that backs up to the person's own storage when they want it. The design idea is that what is on the phone and what is in the library are one wall.**

For people with an iPhone who want one place for their photos, on storage of their own. The Android app and the website stay full ways to use PixelRoll beside it: one account, the same photos, the same names for things.

This epic follows [`pixelroll-mobile-app`](../pixelroll-mobile-app/) (PXN), whose decision (4) said "iPhone later". The look is shared by both and is in its [`look.md`](../pixelroll-mobile-app/look.md). The branch the app grew on is called `orun/PXI-ios-app`; **PXI is the key of the AI integrations**, so the tasks here are PXJ.

## Status
| Field | Value |
|-------|-------|
| Status | In progress on `orun/PXI-ios-app` |
| Cluster | **PXJ** (PXJ0–PXJ3) |
| Owner(s) | `apps/ios` |
| Builds on | The photos API and its change feed (PXA), large uploads (PXU), sessions for phones (PXN-3) |
| Changes | An iPhone app. Nothing on the server |
| Decided by the owner | (1) Its own app in Swift, with the look and ease of iPhone Photos (2026-12-24). (2) Share opens the phone's own drawer; one search button that grows into its box; the topmost photos within reach; all settings (2026-12-29). (3) Years, months and filters on a card from the left (2026-12-29). (4) Newest at the bottom at first, and a choice (2026-12-29) |
| Gate | The Apple developer account, the bundle id, the oldest iPhone, the licence's permission for app stores and publishing are the owner's |
| Shipped as | |

## Read order
1. `design.md`: how it works, and what is out of scope
2. `implementation-plan.md`: the milestones and tasks
3. `risks-and-open-questions.md`: what could go wrong, and what needs the owner
4. `IMPLEMENTATION-STATUS.md`: what is built, kept apart from intent
5. [`look.md`](../pixelroll-mobile-app/look.md) of PXN: how both phone apps look and move

## Milestones at a glance
| Milestone | What it lands | Done when |
|---|---|---|
| PXJ0: the spec | this doc set | it is on `main` |
| PXJ1: a first form | the app as it is on its branch | the owner uses it on an iPhone |
| PXJ2: what the owner found | the five fixes, the card from the left, Sort by, and Locked that reaches Apple's Photos | everything in it was tried on a real iPhone, in one install |
| PXJ3: the App Store | what Apple asks for | anyone can install it |
