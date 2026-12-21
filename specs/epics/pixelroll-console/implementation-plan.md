# pixelroll-console — implementation plan

Milestones land in order. Each is one or more tasks, each task one pull request, each pull request landed with `orun pr land`. A milestone is marked ✅ here when its "done when" list is true, and recorded in `IMPLEMENTATION-STATUS.md`. Task keys are proposals until minted in Orunbase (`task_create` with `adoptKey`); each contract file is written when its task starts.

## PXC0 — the spec
This doc set, landed in the grand epic's PX-1 pull request and attached to this epic with `orun spec push`.

**Done when**
- the five documents are on `main`
- `orun spec list --epic pixelroll-console` shows them

## PXC1 — Storage pages
Connections list and detail, add flow through manifests, Pools, Health, Transfers, Drain progress.

**Tasks**
- PXC-1 — Connections list, detail and add flow
- PXC-2 — Pools page
- PXC-3 — Health and transfers pages

**Done when**
- on stage, an owner adds a Drive connection, sees its quota and health, and drains it from the UI
- Health shows last-copy and under-replicated counts that match the API

## PXC2 — Library and policy pages
Libraries, the policy editor as a form over the JSON rules with dry-run preview, members, AI opt-in, and the Apps page that lists add-ons (the Immich servers pages themselves belong to the immich-server epic, PXK).

**Tasks**
- PXC-4 — Libraries and members
- PXC-5 — Policy editor with dry-run
- PXC-6 — Apps page and add-on navigation

**Done when**
- a policy built in the form round-trips to identical JSON through the API
- dry-run preview shows target connections for recent assets

## PXC3 — Photos web app
Timeline with copy badges, asset viewer with replica list and health, albums, sharing, metadata search, upload through the large-uploads client.

**Tasks**
- PXC-7 — Timeline and asset viewer
- PXC-8 — Albums and sharing
- PXC-9 — Upload client integration

**Done when**
- a user browses, uploads and shares from the browser on stage
- the asset viewer lists each copy with its connection and last verification

## PXC4 — Accessibility and states
WCAG 2.2 AA pass on all new pages, every state designed, copy reviewed.

**Tasks**
- PXC-10 — Accessibility audit and fixes
- PXC-11 — States and copy pass

**Done when**
- an axe run reports no serious violations on every new page
- each list page has empty, loading, error and partial states in the visual tests

## Sequencing note
PXC1 lands first because the later milestones depend on its interfaces. Milestones are user-visible on stage before prod. Cross-epic order is set in the grand epic's sequencing note.
