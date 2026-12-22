# pixelroll-storage-hub (PXH) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| PXH0 — the spec | ✅ Shipped with PX0 | [#3](https://github.com/marvelvarghese/pixelroll/pull/3) |
| PXH1 — Adapter contract and S3 at full breadth | ⚠️ Built; the check on real R2 and B2 buckets is the owner's (below) | [#41](https://github.com/marvelvarghese/pixelroll/pull/41), and this PR |
| PXH2 — Drive, Dropbox, OneDrive, WebDAV | | |
| PXH3 — Governor, health and management | | |
| PXH4 — File index and transfers | | |
| PXH5 — Second-wave providers | | |

## As built
- **PXH1.** `packages/storage-adapters` holds the contract, the S3 and Google Drive adapters PX3 built (moved from storage-hub-worker), streaming hashes, `writeStream`, and the conformance suite, which has no test framework in it. The suite runs in Jest on fakes and in the Storage conformance workflow on a real MinIO built from its pinned source. S3 has multipart uploads, presigned URLs, and presets for twelve services. `:probe` checks the credential, quota, latency and a write, and stores each result.
- **Fixed on the way.** Any member of a workspace, a viewer included, could add, change and remove storage connections; the design says owner or admin, and that is now enforced. Drive's rate-limit and storage-full answers (both 403) are told apart from a permission error, and a Drive key over 124 bytes no longer fails.

## Open for the owner
- **PXH1: R2 and B2 on stage.** On the console's Storage page add one R2 and one B2 bucket with a cap set, then press Check on each. R2 needs the account ID and an R2 API token with Object Read & Write on the bucket; B2 needs the region and an application key. No secret or redirect URI has to be set up first.

## Departures from the design
- The contract keeps PX3's names `put`, `get` and `head` for the design's `write`, `read(range)` and `stat`; `checksum` is a field of what they return, not a call.
- A file has a `path` (what the provider needs to reach it, opaque) and a `name` (where it sits under the root), because Drive has no paths.
- PXH-2 and PXH-3 shipped in one pull request: CI redeploys a Worker only when the Worker's own directory changes, so a package-only PXH-2 would have deployed nothing.
