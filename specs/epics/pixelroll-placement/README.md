# Epic: pixelroll-placement (PXP)

**Copies are only a backup if something decides where they go, checks they are still there, and fixes them when they are not. This epic is the core of the product: per-library placement policies, pools of connections with a pluggable strategy, a PoolLedger that reserves capacity atomically, scrub against provider checksums, repair ordered by risk, drain before removal, rebalance on demand, trash retention, Object Lock, and opt-in erasure coding and client-side encryption. The design idea is filter → rank (weighted rendezvous by default) → reserve → spill, so any Worker computes the same placement without a lookup table, and capacity is never double-booked.**

Every library owner. When it ships they can say "two copies on different providers, favourites three, RAW only to the NAS", see every asset's copy state, and remove a service without losing a photo.

This epic follows the grand epic [`pixelroll-photos-hub`](../pixelroll-photos-hub/) (PX) and refines its design; section numbers like "grand design §1.3" refer to that epic's `design.md`.

## Status
| Field | Value |
|-------|-------|
| Status | Draft |
| Cluster | **PXP** (PXP0–PXP6) |
| Owner(s) | `apps/storage-hub-worker` (PoolLedger DO, placement, scrub/repair/drain Workflows) · `apps/photos-worker` (replica state on assets) · `packages/placement` (pure policy engine and strategies) · `packages/contracts` + `packages/sdk` |
| Builds on | `cirrus baseline-vN` and PX3's PoolLedger and rendezvous, and the storage hub's adapters and transfer engine (PXH) |
| Changes | Adds the pools and placement area described in `design.md`; baseline contexts are reused, not changed. |
| Decisions locked | (1) Policies are ordered rules, first match wins, same JSON in API and console (grand design §1.4). (2) Weighted rendezvous `w / −ln(h)` is the default; priority-fill, balance, two-choices and latency-first are alternatives per pool. (3) Nothing moves on connection add; data moves only on high-water, explicit rebalance, or drain. The exception is a new backup connection, which is back-filled at low priority. (4) Connection roles (primary, backup, spare) set the default policy; no asset ever has fewer than one guaranteed copy. (5) Distributed storage is a beta opt-in: extra copies may be evicted at any time to free space and never count as protection. |
| Gate | PXP1 lands first; each later milestone is user-visible on stage before prod. |
| Shipped as | |

## Read order
1. `design.md` — the resource, the routes, the surfaces, what is out of scope
2. `implementation-plan.md` — the milestones and what "done" means for each
3. `risks-and-open-questions.md` — what could go wrong and what was decided
4. `IMPLEMENTATION-STATUS.md` — what actually shipped (kept distinct from intent)

## Milestones at a glance
| Milestone | What it lands | Done when |
|---|---|---|
| PXP0 — the spec | this doc set (landed with the grand epic's PX0) | merged and pushed with `orun spec push` |
| PXP1 — Policy engine and strategies | see implementation plan | property tests show rendezvous moves only about 1/n of new writes when an n-th connection is added |
| PXP2 — PoolLedger at full breadth | see implementation plan | a load test of 500 concurrent uploads into a nearly-full pool never exceeds any connection's cap |
| PXP3 — Scrub and repair | see implementation plan | corrupting a copy on stage is detected by the next scrub and repaired from a good copy |
| PXP4 — Drain, rebalance and trash | see implementation plan | draining a connection with 10k replicas rebuilds them elsewhere and only then allows removal |
| PXP5 — Protection: Object Lock, erasure coding, encryption | see implementation plan | a locked copy cannot be deleted with the connection's own credentials during retention |
| PXP6 — Distributed storage (beta) | see implementation plan | on stage, a library with distributed storage on fills every connection's free space with extra copies, and a new upload into a full connection evicts extra copies first, never a guaranteed one |
