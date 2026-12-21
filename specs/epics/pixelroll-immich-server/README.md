# Epic: pixelroll-immich-server (PXK)

**PixelRoll is its own photos platform: storage hub, placement, libraries and a native API. Compatibility with the official Immich app is an add-on on top of that platform, not its core. From the PixelRoll console, a workspace owner creates a *virtual Immich server*: they pick which libraries it exposes and who can sign in, and it gets its own hostname. The Immich app points at that URL and behaves as if it were talking to a self-hosted Immich server, with no machine to run. A workspace can have none, one, or several virtual servers, for example one for the family and one for a photo club. Pausing or deleting one never touches a photo. The design idea: a virtual server is a protocol gateway. A separate Worker, `immich-gateway-worker`, translates Immich's REST API onto PixelRoll's native API through service bindings. It owns no photos and no index of its own, only its configuration, sessions and sync checkpoints.**

It is for everyone who wants to use the official Immich mobile app with PixelRoll, and for maintainers who need to know when an Immich release will break the gateway.

This epic follows the grand epic [`pixelroll-photos-hub`](../pixelroll-photos-hub/) (PX) and refines its design. Section numbers like "grand design §2.3" refer to that epic's `design.md`. The grand epic's PX4 lands the first virtual server end to end. This epic carries it to full breadth.

## Status
| Field | Value |
|-------|-------|
| Status | Draft |
| Cluster | **PXK** (PXK0–PXK5) |
| Owner(s) | `apps/immich-gateway-worker` (Immich REST surface, sessions, sync, version gate) · `packages/contracts/immich` (pin, generated types, used endpoints) · `.github/workflows/conformance.yml` · `apps/web-console-next` (Apps → Immich servers) |
| Builds on | `cirrus baseline-vN`, the native photos API of PXA, and PX4's first virtual server |
| Changes | Adds the `immich_server` resource and the gateway Worker described in `design.md`. Baseline contexts and the core Workers are reused, not changed. |
| Decisions locked | (1) Immich compatibility is a plugin. The core API is PixelRoll's own and never takes Immich's shapes. (2) A virtual server is created, paused and deleted from the console or the platform API, and holds no photos. (3) Every Immich call is translated onto the native API through service bindings. The gateway never reads D1 index shards directly. (4) Exactly one supported app major at a time, recorded in `PINNED.md`. (5) Immich's e2e API tests run against a stage virtual server on every PR that touches the gateway. |
| Gate | PXK1 lands first. Each later milestone is user-visible on stage before prod. |
| Shipped as | |

## Read order
1. `design.md`: the resource, the routes, the surfaces, and what is out of scope
2. `implementation-plan.md`: the milestones and what "done" means for each
3. `risks-and-open-questions.md`: what could go wrong and what was decided
4. `IMPLEMENTATION-STATUS.md`: what actually shipped, kept apart from intent

## Milestones at a glance
| Milestone | What it lands | Done when |
|---|---|---|
| PXK0: the spec | This doc set (landed with the grand epic's PX0) | Merged, and pushed with `orun spec push` |
| PXK1: virtual servers at full breadth | Several servers per workspace, library and member selection, custom domains, pause, resume and delete, per-server API keys | On stage, an owner creates two virtual servers over different libraries; each app sees only its own libraries; pausing one makes its app show "server offline" while the other keeps working |
| PXK2: the Immich surface over the core | Albums, sharing, partners, tags, stacks, memories, map, search, trash, download and jobs, each translated onto the native API | The pinned app creates a shared album, a second user sees it and comments, and the e2e tests for those groups pass on a stage virtual server |
| PXK3: sync and multi-device | The pinned major's sync API, fed by the native change feed | Two phones on the pinned app stay in sync through edits, deletes and album changes, including changes made in PixelRoll's own web app |
| PXK4: conformance, flags and version gate | The whole upstream e2e suite in CI, feature flags from capabilities, and a version gate | The conformance report lists every upstream test as pass or expected-fail, with zero fails on `main`, and an app one major ahead gets the version message instead of broken screens |
| PXK5: major upgrade playbook | A documented and rehearsed process for moving the pin | The playbook is rehearsed once against the next Immich release candidate, with findings recorded |
