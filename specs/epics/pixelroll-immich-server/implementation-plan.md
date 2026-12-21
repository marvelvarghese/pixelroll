# pixelroll-immich-server: implementation plan

Milestones land in order. Each is one or more tasks, each task one pull request, and each pull request is landed with `orun pr land`. A milestone is marked ✅ here when its "done when" list is true, and is recorded in `IMPLEMENTATION-STATUS.md`. Task keys are proposals until minted in Orunbase (`task_create` with `adoptKey`). Each contract file is written when its task starts.

## PXK0: the spec
This doc set, landed in the grand epic's PX-1 pull request and attached to this epic with `orun spec push`.

**Done when**
- the five documents are on `main`;
- `orun spec list --epic pixelroll-immich-server` shows them.

## PXK1: virtual servers at full breadth
PX4 lands one virtual server per workspace with all libraries and all members. This milestone adds several servers per workspace, library and member selection, custom domains, pause, resume and delete, session lists with revoke, and per-server API keys.

**Tasks**
- PXK-1: several servers per workspace, with library and member scoping
- PXK-2: pause, resume and delete, and session revoke
- PXK-3: custom domains through Cloudflare for SaaS
- PXK-4: the console's Apps → Immich servers list and detail at full breadth

**Done when**
- on stage, an owner creates two virtual servers over different libraries, and each app sees only its own libraries;
- pausing one makes its app show "server offline" while the other keeps working;
- deleting a server leaves every asset and album in place in PixelRoll's web app.

## PXK2: the Immich surface over the core
Each Immich group is translated onto the native API of PXA: albums and shared albums, shared links, partners, activities, tags, stacks, memories, map markers, metadata search, trash, download, folder view, and jobs status (native Workflows reported in Immich's job shape). Smart search, people and faces are mapped once the AI epic (PXI) exposes them, and report "feature off" until then.

**Tasks**
- PXK-5: albums, shared links, partners and activities
- PXK-6: tags, stacks and memories
- PXK-7: map, search, trash, download and folder view
- PXK-8: jobs status and server statistics from the core

**Done when**
- the pinned app creates a shared album, a second user sees it and comments;
- Immich's e2e tests for these groups pass against a stage virtual server.

## PXK3: sync and multi-device
The pinned major's sync API (streams, checkpoints per device, acks), fed by the native change feed (PXA4).

**Tasks**
- PXK-9: sync streams and checkpoints over the change feed
- PXK-10: sync e2e on two devices

**Done when**
- two phones on the pinned app stay in sync through edits, deletes and album changes;
- a change made in PixelRoll's own web app reaches both phones.

## PXK4: conformance, flags and version gate
Run the whole upstream e2e API suite at the pinned tag, with expected failures for unbuilt features and a required check for everything built. Flags per server come from built features and AI connections. A version gate answers unsupported app versions with a message the app displays.

**Tasks**
- PXK-11: the full e2e suite in CI, with an expected-fail list and a report per release
- PXK-12: feature flags from capabilities
- PXK-13: the version gate

**Done when**
- the conformance report lists every upstream e2e test as pass, expected-fail (feature off) or fail, and fails are zero on `main`;
- an app one major ahead gets the version message instead of broken screens.

## PXK5: major upgrade playbook
A documented and rehearsed process for moving the pin to the next Immich major: diff the OpenAPI, regenerate types, update the mappings, run the suite, release.

**Tasks**
- PXK-14: the upgrade playbook and one rehearsal

**Done when**
- the playbook is rehearsed once against the next Immich release candidate, with findings recorded.

## Sequencing note
PXK1 lands first because the later milestones depend on its scoping. PXK2 and PXK3 follow the matching PXA milestones: each Immich group needs its native endpoint first. Milestones are user-visible on stage before prod. Cross-epic order is set in the grand epic's sequencing note.
