# pixelroll-placement — implementation plan

Milestones land in order. Each is one or more tasks, each task one pull request, each pull request landed with `orun pr land`. A milestone is marked ✅ here when its "done when" list is true, and recorded in `IMPLEMENTATION-STATUS.md`. Task keys are proposals until minted in Orunbase (`task_create` with `adoptKey`); each contract file is written when its task starts.

## PXP0 — the spec
This doc set, landed in the grand epic's PX-1 pull request and attached to this epic with `orun spec push`.

**Done when**
- the five documents are on `main`
- `orun spec list --epic pixelroll-placement` shows them

## PXP1 — Policy engine and strategies
`packages/placement`: rule matching, spread constraints (account/provider/location), the five strategies, deterministic tests; the policy API with validation and dry-run.

**Tasks**
- PXP-1 — Policy rules, matching and validation
- PXP-2 — Strategies: rendezvous, priority-fill, balance, two-choices, latency-first
- PXP-3 — Policy API and dry-run
- PXP-15 — Connection roles (primary, backup, spare), the role-based default, and back-fill for a new backup

**Done when**
- property tests show rendezvous moves only about 1/n of new writes when an n-th connection is added
- dry-run on stage lists the target connections for a sample of assets and respects `spread: provider`
- marking a new connection as backup back-fills every existing asset, and health then shows each with one more guaranteed copy

## PXP2 — PoolLedger at full breadth
Reservations with expiry, high-water mark (90%), quota refresh, spill, under-replication with visible reason; concurrency test with many parallel uploads.

**Tasks**
- PXP-4 — Reservations, high-water and spill
- PXP-5 — Under-replication state and badges

**Done when**
- a load test of 500 concurrent uploads into a nearly-full pool never exceeds any connection's cap
- an asset that cannot reach its copy count is marked under-replicated with a reason and queued

## PXP3 — Scrub and repair
Scrub Workflow (weekly checksum compare, daily 0.5% sampled full reads, rescan after token restore); repair queue ordered by risk (missing copies, favourites/originals before thumbnails, oldest first, last-copy jumps the queue).

**Tasks**
- PXP-6 — Scrub Workflow
- PXP-7 — Repair queue and Workflow

**Done when**
- corrupting a copy on stage is detected by the next scrub and repaired from a good copy
- the health page's last-copy counter matches a direct index query

## PXP4 — Drain, rebalance and trash
Drain before removal (DELETE refused until drained), rebalance on high-water or button (copy → verify → delete, low priority), trash folder per service with retention, hard delete only after retention.

**Tasks**
- PXP-8 — Drain Workflow and removal guard
- PXP-9 — Rebalance Workflow
- PXP-10 — Trash retention per service

**Done when**
- draining a connection with 10k replicas rebuilds them elsewhere and only then allows removal
- a deleted asset's copies sit in each service's trash folder until retention expires

## PXP5 — Protection: Object Lock, erasure coding, encryption
Opt-in per rule: Object Lock on one S3/R2 copy; Reed–Solomon k+m sharding with shards in distinct failure domains; client-side encryption with user-held keys. Unified reads with hedging and fallback across replicas and shards.

**Tasks**
- PXP-11 — Object Lock rules
- PXP-12 — Erasure coding (Reed–Solomon) and shard placement
- PXP-13 — Client-side encryption
- PXP-14 — Hedged reads and fallback across copies

**Done when**
- a locked copy cannot be deleted with the connection's own credentials during retention
- a 4+2 erasure-coded asset is rebuilt after two of its six connections are removed
- an encrypted library's objects are unreadable in the provider's own app

## PXP6 — Distributed storage (beta)
The opt-in mode from design §2a: a filler that puts extra copies on every connection with free space, eviction inside PoolLedger when space is needed, the floor of one verified guaranteed copy, permanent deletes, cooldown against thrash, and the console switch with honest labels. It starts with the research questions in `docs/research/distributed-storage-beta.md`; any answer that changes the design is recorded here before code.

**Tasks**
- PXP-16 — Research spike: provider delete and quota behaviour, eviction order, thrash
- PXP-17 — Filler Workflow and eviction in PoolLedger
- PXP-18 — Console switch, labels and fill/evict history

**Done when**
- on stage, a library with distributed storage on fills every connection's free space with extra copies
- a new upload into a full connection evicts extra copies first, and never a guaranteed one
- a load test with uploads and deletes running for an hour shows no connection filled and evicted more than once inside the cooldown
- turning the switch off removes every extra copy and leaves guaranteed copies untouched

## Sequencing note
PXP1 lands first because the later milestones depend on its interfaces. Milestones are user-visible on stage before prod. Cross-epic order is set in the grand epic's sequencing note.
