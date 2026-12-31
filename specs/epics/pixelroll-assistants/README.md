# Epic: pixelroll-assistants (PXV)

**People ask their phone for photos, and it looks only into its own maker's app. This epic lets Siri and Gemini find photos in PixelRoll and show them in the answer. The design idea is that the phone answers from what the app gave it, so PixelRoll's server learns nothing of it.**

For people who ask rather than scroll. It matters most for photos that are no longer on the phone.

This epic follows [`pixelroll-iphone-app`](../pixelroll-iphone-app/) (PXJ) and [`pixelroll-mobile-app`](../pixelroll-mobile-app/) (PXN).

## Status
| Field | Value |
|-------|-------|
| Status | Written; nothing is built yet |
| Cluster | **PXV** (PXV0–PXV3) |
| Owner(s) | `apps/ios` · `apps/android` |
| Builds on | The search on the phone (PXJ-9, PXN-25), Locked (PXJ-8, PXN-24) |
| Changes | What the apps give to the phone's assistant, and a switch for it |
| Decided by the owner | Both assistants are wanted (2026-12-29); Siri first |
| Gate | Gemini needs Google to accept PixelRoll, which the owner applies for |
| Shipped as | |

## Read order
1. `design.md`: how it works, and what is out of scope
2. `implementation-plan.md`: the milestones and tasks
3. `risks-and-open-questions.md`: what could go wrong, and what needs the owner
4. `IMPLEMENTATION-STATUS.md`: what is built, kept apart from intent

## Milestones at a glance
| Milestone | What it lands | Done when |
|---|---|---|
| PXV0: the spec | this doc set | it is on `main` |
| PXV1: Siri | set phrases, and Apple's own list of photo actions | photos show in the answer on a real iPhone, and a locked one never does |
| PXV2: Gemini | one action of the Android app | Google has accepted PixelRoll and testers see photos in the answer |
| PXV3: by voice | acts that can be taken back | an album is made by asking, and can be taken back |
