# Epic: pixelroll-console (PXC)

**Placement only earns trust if people can see it. This epic builds the console surfaces that make the hub legible (connections, pools, health, libraries and their policies, integrations, and the Apps page where people create virtual Immich servers) and our own photos web app on the native API. The design idea is that every screen is a view over the same API the app and CLI use, and the most important number on every page is how many photos are down to their last copy.**

Workspace owners managing storage, and every user who wants a browser timeline. When it ships, everything the API can do has a screen, with loading, empty, error and partial states.

This epic follows the grand epic [`pixelroll-photos-hub`](../pixelroll-photos-hub/) (PX) and refines its design; section numbers like "grand design §1.3" refer to that epic's `design.md`.

## Status
| Field | Value |
|-------|-------|
| Status | Draft |
| Cluster | **PXC** (PXC0–PXC4) |
| Owner(s) | `apps/web-console-next` (console pages) · `apps/photos-web` (photos web app on PixelRoll's own domain, or a route group in web-console-next, decided in the first milestone) · `packages/sdk` |
| Builds on | `cirrus baseline-vN` and the baseline console shell, auth and design system; PX3's minimal timeline page |
| Changes | Adds the web console and photos web app area described in `design.md`; baseline contexts are reused, not changed. |
| Decisions locked | (1) Console and photos web app use only the public SDK. (2) Every list has empty, loading, error and partial states. (3) Health page leads with last-copy and under-replicated counts. |
| Gate | PXC1 lands first; each later milestone is user-visible on stage before prod. |
| Shipped as | |

## Read order
1. `design.md` — the resource, the routes, the surfaces, what is out of scope
2. `implementation-plan.md` — the milestones and what "done" means for each
3. `risks-and-open-questions.md` — what could go wrong and what was decided
4. `IMPLEMENTATION-STATUS.md` — what actually shipped (kept distinct from intent)

## Milestones at a glance
| Milestone | What it lands | Done when |
|---|---|---|
| PXC0 — the spec | this doc set (landed with the grand epic's PX0) | merged and pushed with `orun spec push` |
| PXC1 — Storage pages | see implementation plan | on stage, an owner adds a Drive connection, sees its quota and health, and drains it from the UI |
| PXC2 — Library and policy pages | see implementation plan | a policy built in the form round-trips to identical JSON through the API |
| PXC3 — Photos web app | see implementation plan | a user browses, uploads and shares from the browser on stage |
| PXC4 — Accessibility and states | see implementation plan | an axe run reports no serious violations on every new page |
