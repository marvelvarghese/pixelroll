# PX1 spike: phase 0 measurements

Measured on stage (`pixelroll-*-stage.cookpool.workers.dev`), Cloudflare Workers, 2026-12-22. Every number names how it was taken. The PX1 milestone's "done when" asks for thumbnail latency, upload throughput, D1 bytes per asset and bucket query time, and Vectorize filtered-query time; each section says which of those it answers and what is still open.

## Bindings (PX-2)

`GET /v1/organizations/{org}/photos/health`, one call:

| Binding | Result | Latency |
|---|---|---|
| D1 index shard `DB_IDX_00` (`SELECT 1`) | ok | 265 ms (first call, cold) |
| Images (`info` on a 1×1 PNG) | ok | 202 ms |
| Media Transformations | bound | n/a |
| Workflow `ASSET_PIPELINE` | bound; an instance ran both steps to `complete` | queued → complete in < 15 s |
| storage-hub-worker (service binding) | ok | 28 ms |

## Thumbnails through Images and the Cache API (PX-4)

Source: three public Wikimedia Commons photos (0.46–1.55 MB JPEG/PNG), because no storage connection exists yet. Output WebP, quality 80, `fit: cover`.

In-Worker bench (`POST …/photos/spike/thumbs:bench`, 12 thumbnails cold, then the same 12 again):

| Size | Cold total p50 / p95 | Source fetch p50 / p95 | Transform p50 / p95 | Bytes p50 | Warm total p50 / p95 | Warm cache hits |
|---|---|---|---|---|---|---|
| 250 px | 102 / 1491 ms | 12 / 520 ms | 84 / 967 ms | 7.6 KB | 94 / 120 ms | 0 of 12 |
| 720 px | 204 / 425 ms | 18 / 51 ms | 172 / 364 ms | 50 KB | 196 / 242 ms | 0 of 12 |

End to end from a client in India through api-edge (20 requests per pass, 250 px, curl `time_total`): cold p50 275 ms, p95 438 ms; warm p50 280 ms, p95 346 ms.

**Finding: the Cache API does nothing on `workers.dev`.** Every warm request was a miss and re-ran the transform. Cloudflare documents that cache operations on `*.workers.dev` have no effect; caching needs the Worker on a zone (a custom domain). Recorded as risk PX-R. Until the domain is set up, every thumbnail costs one Images transform (~85 ms p50 at 250 px) plus the source read.

**Still open:** the Drive and R2 legs of the source read (needs a storage connection added in the app; PX-3), and writing derived files to `.photos/` (PX-14).

## D1 index shard at 200k assets (PX-7)

A spike copy of design §1.2's `asset` table with its timeline index `(tenant_id, library_id, trashed_at, taken_at DESC)` and the per-library checksum unique index, in `DB_IDX_00` on stage. 200,000 deterministic synthetic assets for one tenant: twelve years of `taken_at`, 8% video, EXIF as JSON (~200 bytes), 60% geotagged.

| Measure | Result |
|---|---|
| Load | 40 requests of 5,000 rows (5 rows per INSERT, 200 statements per batch): 172 s in all, 3.8–5.4 s per 5,000 rows |
| Database size after 200k | 103.9 MB (`meta.size_after`) |
| **Bytes per asset** (row and both indexes) | **520** |
| Assets per 10 GB shard | about 19 million |
| Bucket list: 144 month buckets, `GROUP BY` over 200k rows (30 runs) | SQL p50 214 ms, p95 275 ms; wall p50 438 ms, p95 503 ms |
| One month's bucket, ~1,400 rows (30 runs, months spread over the span) | SQL p50 9.6 ms, p95 15.6 ms; wall p50 310 ms, p95 467 ms |
| Plan for one bucket | `SEARCH spike_asset USING INDEX spike_asset_timeline (tenant_id=? AND library_id=? AND trashed_at=? AND taken_at>? AND taken_at<?)` |

What this changes:
- **The bucket list should not be a `GROUP BY` per request** at this size: keep a per-library `bucket_count` table updated with each asset change (PX-9), or cache the list per change-feed position. It is the timeline's first call.
- **One bucket's wall time is transfer, not SQL** (9.6 ms of 310 ms): page buckets (e.g. 200 rows with a cursor on `taken_at, id`) rather than returning a whole month.
- Wall times are from photos-worker on stage to D1 and back; D1's own `duration` is the SQL figure.

## Vectorize at 200k vectors (PX-7): not measured

The workspace's Cloudflare connection gets HTTP 403 on `/vectorize/v2/indexes`, so the 512-dim index was never created and the binding is out (PR #12). The load (`sizing:vectors`, three in four vectors in one tenant and the rest across 50) and the query timing (`sizing:vquery`, filtered top-20, cross-tenant matches counted) are ready to run once the connection grants Vectorize read and edit.

## Two copies (PX-3) and scrub (PX-5)

Adapters and the corruption drill are proven against fakes (tests in `tests/photos-worker`). The live run (upload throughput to R2 and Drive, the first-replica-wins read, a corrupted copy caught by the next scrub) waits for a storage connection; on stage the routes answer `409 no_connections` until then.

_The spike routes (`/photos/spike/…`, `/storage/spike/…`) were removed in PX2 (PX-11). The measurements above are what they produced._
