# pixelroll-placement — design

Refines the grand design (`../pixelroll-photos-hub/design.md`). Worker and package names are confirmed against the bootstrapped repository when the first task of this epic starts.

## 1. The resource
Uses `pool`, `pool_member`, `policy`, `replica`, `transfer` (grand design §1.2–1.3). PoolLedger DO storage: `reservation` (id `rsv_…`, connection_id, bytes, expires_at), `used_bytes` per connection, last quota reading. Adds `scrub_run` (id `scr_…`: pool or connection, started_at, checked, mismatches, sampled_reads) and `repair_item` (asset_id, missing, risk_rank, reason). Roles: `connection.role` (primary|backup|spare; grand design §1.4). Erasure: `replica.shard_index`, `asset.erasure {k,m}`. Encryption: `library.encryption {enabled, key_id, wrapped_key_hint}` (keys never on the server in clear).

## 2. The API
`POST /v1/organizations/{org}/storage/policies/{plc}:dry-run`, `POST …/pools/{pol}:rebalance`, `POST …/connections/{con}/drain`, `GET …/storage/health` (under-replicated, last-copy, scrub runs), `GET …/storage/repairs`. Immich surface is unaffected except the asset detail gains replica info through our web app only.

## 2a. Connection roles
**Roles.** The policy engine turns roles into an implicit rule: one guaranteed copy on a primary, plus one on each backup, spread across failure domains. Explicit rules override it but are validated to keep at least one guaranteed copy. Marking a connection as backup queues a low-priority back-fill of every asset; turning a backup into a spare schedules its copies for removal after a guaranteed copy elsewhere is verified.

## 3. The console
Connection add and detail → role selector ("Use as backup? Every photo gets a copy here."). Library → Policy editor (rules as form, dry-run preview of where the last 100 assets would go), Pools (strategy, fill bars, high-water warning), Health (last-copy counter first, repair queue, scrub history), Connection → Drain with progress.

## 4. Events, secrets, and integrations
Events `photos.replica.lost|repaired`, `storage.pool.high_water`, `storage.drain.completed`. Object Lock uses the S3 adapter's `object_lock` capability (retention mode GOVERNANCE or COMPLIANCE, set per rule). Client-side encryption: keys derived in the client (web app / CLI) from a user passphrase; providers and the server see ciphertext; thumbnails for encrypted libraries are generated client-side.

## 5. Out of scope
Adapter work (PXH), upload transport (PXU). Distributed storage (§6), which is future scope.

## 6. Future scope: distributed storage
Not planned. The product owner proposed it on 2026-12-21 and moved it to future scope the same day. This section keeps the design so it can be picked up later as its own milestone; the research is in `docs/research/distributed-storage-beta.md`, and the open risks are under "Future scope" in `risks-and-open-questions.md`.

**The idea.** An opt-in mode per library. After the guaranteed copies are placed, PixelRoll puts **extra copies** of each photo on every connection that has free space, and deletes those extra copies when space is needed for another file. Every photo keeps at least one verified copy, and the guaranteed copies its roles ask for.

**Sketch.** Two replica classes, `replica.class: guaranteed|extra`, and per library `library.distributed {enabled, low_water: 0.80, high_water: 0.90, cooldown_hours: 24}`. PoolLedger keeps `extra_bytes` per connection beside `used_bytes`. Events `storage.extra.filled|evicted`; the console has a beta switch with a plain warning and a fill/evict history.

**How it would work.** A low-priority filler Workflow copies assets to connections that are below the low-water mark and do not yet hold a copy, as `class: extra`. Order: favourites and originals first, then newest. Rules:
1. **Floor.** Guaranteed copies are never evicted. Every asset keeps at least one verified copy, whatever the settings.
2. **Evict before refuse.** When PoolLedger cannot reserve bytes on a connection, it evicts extra copies there until the reservation fits plus a headroom of 2% of the cap. Eviction order: assets with the most extra copies first, then largest, then least recently viewed.
3. **Permanent delete.** An evicted extra copy is deleted permanently, not moved to the service's trash, because trash still counts toward quota on Google Drive (and is not verified for other providers). Before evicting, PoolLedger checks the asset still has a guaranteed copy verified within the scrub window.
4. **No thrash.** Fill only below low-water; evict only when a reservation needs it; a connection that evicted is not refilled for `cooldown_hours`.
5. **Honest labels.** Extra copies never count toward "copies" in health; the asset shows "2 guaranteed + 3 extra". Extra copies are used for faster reads and as repair sources.
6. **Quota lag.** Providers report free space late (Google says up to 48–72 hours after large deletions), so PoolLedger trusts its own ledger first and treats provider quota as an upper bound (PXP-A).

**Out of scope even then:** distributing across other users' storage (peer-to-peer). It would only ever use the library owner's own connections.

