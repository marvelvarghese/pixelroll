# Epic: pixelroll-on-the-phone (PXF)

**A phone knows enough about its photos to tidy them up, to notice a journey, and to find a red kite, without sending any of them anywhere. This epic makes PixelRoll do that. The design idea is that whatever PixelRoll works out about photos is worked out on the phone, kept there, and can be deleted with one press.**

For people with thousands of photos and no wish to sort them. It is the private way beside [`pixelroll-ai-integrations`](../pixelroll-ai-integrations/) (PXI), where a person connects a model of their own.

This epic follows [`pixelroll-mobile-app`](../pixelroll-mobile-app/) (PXN) and [`pixelroll-iphone-app`](../pixelroll-iphone-app/) (PXJ).

## Status
| Field | Value |
|-------|-------|
| Status | Written; nothing is built yet |
| Cluster | **PXF** (PXF0–PXF3) |
| Owner(s) | `apps/ios` · `apps/android` · for PXF-5 `apps/photos-worker` and `apps/web-console-next` |
| Builds on | The search on the phone (PXJ-9, PXN-25) |
| Changes | A list for clearing out, albums of journeys, search by content, people |
| Decided by the owner | Cleanup that always asks first, trips that ask before an album is made, search on the phone without a connection, people by name, naming by voice in English (2026-12-29) |
| Gate | Faces wait for a lawyer's answer. The search model waits for its trial on real phones |
| Shipped as | |

## Read order
1. `design.md`: how it works, and what is out of scope
2. `implementation-plan.md`: the milestones and tasks
3. `risks-and-open-questions.md`: what could go wrong, and what needs the owner
4. `IMPLEMENTATION-STATUS.md`: what is built, kept apart from intent

## Milestones at a glance
| Milestone | What it lands | Done when |
|---|---|---|
| PXF0: the spec | this doc set | it is on `main` |
| PXF1: cleanup and trips | what needs no model | a library of samples gives the same answer on both phones and nothing is offered that should not be |
| PXF2: search by what is in a photo | a trial, then both apps | the test set finds what it should in both apps without a connection |
| PXF3: people | names, given by hand or by voice | the lawyer has answered, and faces never left the phone |
