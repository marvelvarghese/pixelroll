# Epic: pixelroll-editing (PXE)

**Both phone apps can change four things about a picture, and the website none. This epic gives all three the tools people use every day, and one way to write an edit down. The design idea is that an edit is a short list of settings kept beside the original, so that it can be opened again, taken back, and pasted onto other photos.**

For everybody who crops, brightens and straightens. Not for those who retouch for a living.

This epic follows [`pixelroll-mobile-app`](../pixelroll-mobile-app/) (PXN), [`pixelroll-iphone-app`](../pixelroll-iphone-app/) (PXJ) and [`pixelroll-photos-api`](../pixelroll-photos-api/) (PXA).

## Status
| Field | Value |
|-------|-------|
| Status | Written; nothing is built yet |
| Cluster | **PXE** (PXE0–PXE4) |
| Owner(s) | `apps/ios` · `apps/android` · `apps/web-console-next` · `apps/photos-worker` and `packages/contracts` for the format |
| Builds on | The editors of PXJ-1 and PXN-18, replacing a photo's file (PXA-12) |
| Changes | One format, one more thing the library keeps with a photo, and tools in three places |
| Decided by the owner | The everyday tools are built (2026-12-29); the eraser that fills in waits for a model with clear rights (2026-12-29) |
| Gate | PXE-1 lands first. No edit may ever be the only copy |
| Shipped as | |

## Read order
1. `design.md`: how it works, and what is out of scope
2. `implementation-plan.md`: the milestones and tasks
3. `risks-and-open-questions.md`: what could go wrong, and what needs the owner
4. `IMPLEMENTATION-STATUS.md`: what is built, kept apart from intent

## Milestones at a glance
| Milestone | What it lands | Done when |
|---|---|---|
| PXE0: the spec | this doc set | it is on `main` |
| PXE1: nothing is lost | the format, and originals that can always be had back | an edit made on one phone is opened again on the other and taken back |
| PXE2: the everyday tools | Auto, sliders, free crop, turning, and pasting an edit | the same edit looks the same on both phones and in the browser |
| PXE3: more | perspective, drawing, only the person, spots | each is behind More, and the first screen has not grown |
| PXE4: an eraser that fills in | larger things taken out | a model with clear rights does it on the phone |
