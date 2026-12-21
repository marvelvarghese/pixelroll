# Epic: pixelroll-open-source (PXO)

**An AGPL project that ports another project's code has obligations before its first public commit: licence, attribution of every ported file, trademark care, and a way for others to contribute and to run their own instance. This epic makes the repository ready to be public and easy to self-host on one Cloudflare account. The design idea is that attribution is checked by CI, not remembered.**

Contributors, self-hosters, and the Immich project, whose code and name we must respect.

This epic follows the grand epic [`pixelroll-photos-hub`](../pixelroll-photos-hub/) (PX) and refines its design; section numbers like "grand design §1.3" refer to that epic's `design.md`.

## Status
| Field | Value |
|-------|-------|
| Status | Draft |
| Cluster | **PXO** (PXO0–PXO3) |
| Owner(s) | repository root (`LICENSE`, `NOTICE`, `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`) · `docs/self-host/` · `.github/workflows/attribution.yml` |
| Builds on | `cirrus baseline-vN` and the bootstrapped repository's CI |
| Changes | Adds the open-source readiness area described in `design.md`; baseline contexts are reused, not changed. |
| Decisions locked | (1) AGPL-3.0 for the whole repository. (2) Every ported file carries an upstream header (path, commit, licence) and is listed in NOTICE; CI fails a ported file without one. (3) The name never includes 'Immich'; the app is referred to descriptively. |
| Gate | PXO1 lands first; each later milestone is user-visible on stage before prod. |
| Shipped as | |

## Read order
1. `design.md` — the resource, the routes, the surfaces, what is out of scope
2. `implementation-plan.md` — the milestones and what "done" means for each
3. `risks-and-open-questions.md` — what could go wrong and what was decided
4. `IMPLEMENTATION-STATUS.md` — what actually shipped (kept distinct from intent)

## Milestones at a glance
| Milestone | What it lands | Done when |
|---|---|---|
| PXO0 — the spec | this doc set (landed with the grand epic's PX0) | merged and pushed with `orun spec push` |
| PXO1 — Licence, notice and attribution check | see implementation plan | the attribution CI check fails on a test PR that adds a ported file without a header |
| PXO2 — Community files | see implementation plan | the community files exist and GitHub's community profile shows them complete |
| PXO3 — Self-host guide | see implementation plan | a fresh Cloudflare account follows the guide to a working instance, recorded in IMPLEMENTATION-STATUS |
