# pixelroll-photos-hub (PX): implementation status

As-built ≠ intent. This file records what actually shipped, and every place the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| PX0: the spec | ✅ Shipped 2026-12-21 | [#3](https://github.com/marvelvarghese/pixelroll/pull/3) (`4e85fb1`) |
| PX1: the spike | ⚠️ Shipped 2026-12-22 with two items open (below) | [#6](https://github.com/marvelvarghese/pixelroll/pull/6), [#7](https://github.com/marvelvarghese/pixelroll/pull/7), [#8](https://github.com/marvelvarghese/pixelroll/pull/8), [#9](https://github.com/marvelvarghese/pixelroll/pull/9), [#10](https://github.com/marvelvarghese/pixelroll/pull/10), [#11](https://github.com/marvelvarghese/pixelroll/pull/11), [#12](https://github.com/marvelvarghese/pixelroll/pull/12), [#13](https://github.com/marvelvarghese/pixelroll/pull/13), and this PR |
| PX2: the index | ✅ Shipped 2026-12-22 | [#15](https://github.com/marvelvarghese/pixelroll/pull/15), [#16](https://github.com/marvelvarghese/pixelroll/pull/16), [#17](https://github.com/marvelvarghese/pixelroll/pull/17), and this PR |
| PX3: first library | | |
| PX4: the first virtual Immich server | | |

## Departures from the design
- PX0 shipped under the name PixelRoll; the drafts were written as Skyroll (risk PX-Q).
- PX-F was decided after PX0: connection roles (PXP-19). Distributed storage was planned, then moved to future scope (PXP-20).
- **PX1 open items.** (1) Upload throughput and the live R2 and Drive legs (two-copy write, first-replica read, scrub drill on real providers) need a storage connection; connections are added in the app, which PX3 builds (PX-12, PX-16), so these numbers move to PX3's done-when. The adapters and the drill are proven against fakes. (2) Vectorize filtered-query time: the workspace's Cloudflare connection has no Vectorize permission (HTTP 403); the routes and the ensure tool are ready, and the binding comes back when the owner grants it.
- **PX1 departures.** The spike's "test page" is the API (no console page until PX-16). The official app probe (PX-6) read the app's source at the pinned tag instead of recording a phone against a stub server; PX4's phone check confirms it. Thumbnail sources were public sample photos, not a user's storage.
- **PX1 findings that change later work.** The Cache API does nothing on `workers.dev` (risk PX-R): thumbnail caching needs the custom domain. The Immich v4 app builds its timeline from `/sync/stream` and no longer calls `/timeline/buckets` (risk PX-G): sync is PX4's critical path. Ids go on the Immich wire as UUIDs with the ULID's bytes (`packages/contracts/src/immich-ids.ts`). D1 holds about 19M assets per shard (risk PX-B); the bucket list needs a counts table (PX-9). The spike's `spike_asset` table and `/spike/` routes are removed in PX2.
- **PX2 as built.** The photos control shard and four index shards are separate D1 databases per environment (`cloudflare-d1`), migrated by the existing `db-migrate` component, which now applies `packages/db/src/photos-manifest.ts` to every photos shard named in the wiring after the platform database. Tenancy is `packages/photos-db` (`TenantScope`): every statement binds `tenant_id` from a context only `resolveTenant`/`createTenant` make; a lint rule in both photos workers refuses raw D1 calls; `tests/photos-db` runs on SQLite in CI and includes a deliberate cross-tenant read that returns nothing. Both workers check org membership through membership-worker (non-members get 404).
- **PX2 departures.** The index schema adds `photos_bucket_count` (PX-7 measured the per-request `GROUP BY` at 214 ms p50) and a per-stream-type `photos_device_cursor` (PX-6: the Immich app syncs 20 typed streams). Shard choice is "fewest tenants" until a shard nears the 8 GB fill threshold (risk PX-B). The PX1 spike routes and the `PHOTOS_SPIKE` flag are gone; the adapters, scrub, thumbnail and pipeline modules stay for PX3. Prod's health route is checked unauthenticated (401) only: prod sends sign-in codes by email, so no test session exists there.

