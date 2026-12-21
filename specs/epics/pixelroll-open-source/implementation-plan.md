# pixelroll-open-source — implementation plan

Milestones land in order. Each is one or more tasks, each task one pull request, each pull request landed with `orun pr land`. A milestone is marked ✅ here when its "done when" list is true, and recorded in `IMPLEMENTATION-STATUS.md`. Task keys are proposals until minted in Orunbase (`task_create` with `adoptKey`); each contract file is written when its task starts.

## PXO0 — the spec
This doc set, landed in the grand epic's PX-1 pull request and attached to this epic with `orun spec push`.

**Done when**
- the five documents are on `main`
- `orun spec list --epic pixelroll-open-source` shows them

## PXO1 — Licence, notice and attribution check
AGPL-3.0 LICENSE, NOTICE, header convention, CI check for ported files, source link in the server and web.

**Tasks**
- PXO-1 — LICENSE, NOTICE and source link
- PXO-2 — Attribution CI check

**Done when**
- the attribution CI check fails on a test PR that adds a ported file without a header
- `/api/server/about` returns the source URL

## PXO2 — Community files
CONTRIBUTING, code of conduct, security policy, issue and PR templates matching the task-branch-PR flow.

**Tasks**
- PXO-3 — Contributing, conduct and security policy

**Done when**
- the community files exist and GitHub's community profile shows them complete

## PXO3 — Self-host guide
Deploy your own instance on one Cloudflare account, with bring-your-own OAuth clients and the provider terms notes.

**Tasks**
- PXO-4 — Self-host guide and rehearsal

**Done when**
- a fresh Cloudflare account follows the guide to a working instance, recorded in IMPLEMENTATION-STATUS

## Sequencing note
PXO1 lands first because the later milestones depend on its interfaces. Milestones are user-visible on stage before prod. Cross-epic order is set in the grand epic's sequencing note.
