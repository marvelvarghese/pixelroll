# pixelroll-placement — design

Refines the grand design (`../pixelroll-photos-hub/design.md`). Worker and package names are confirmed against the bootstrapped repository when the first task of this epic starts.

## 1. The resource
Uses `pool`, `pool_member`, `policy`, `replica`, `transfer` (grand design §1.2–1.3). PoolLedger DO storage: `reservation` (id `rsv_…`, connection_id, bytes, expires_at), `used_bytes` per connection, last quota reading. Adds `scrub_run` (id `scr_…`: pool or connection, started_at, checked, mismatches, sampled_reads) and `repair_item` (asset_id, missing, risk_rank, reason). Erasure: `replica.shard_index`, `asset.erasure {k,m}`. Encryption: `library.encryption {enabled, key_id, wrapped_key_hint}` (keys never on the server in clear).

## 2. The API
`POST /v1/organizations/{org}/storage/policies/{plc}:dry-run`, `POST …/pools/{pol}:rebalance`, `POST …/connections/{con}/drain`, `GET …/storage/health` (under-replicated, last-copy, scrub runs), `GET …/storage/repairs`. Immich surface is unaffected except the asset detail gains replica info through our web app only.

## 3. The console
Library → Policy editor (rules as form, dry-run preview of where the last 100 assets would go), Pools (strategy, fill bars, high-water warning), Health (last-copy counter first, repair queue, scrub history), Connection → Drain with progress.

## 4. Events, secrets, and integrations
Events `photos.replica.lost|repaired`, `storage.pool.high_water`, `storage.drain.completed`. Object Lock uses the S3 adapter's `object_lock` capability (retention mode GOVERNANCE or COMPLIANCE, set per rule). Client-side encryption: keys derived in the client (web app / CLI) from a user passphrase; providers and the server see ciphertext; thumbnails for encrypted libraries are generated client-side.

## 5. Out of scope
Choosing the default policy (open question PX-F in the grand epic), adapter work (PXH), upload transport (PXU).
