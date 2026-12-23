# pixelroll-large-uploads (PXU) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| PXU0 — the spec | ✅ Shipped with PX0 | [#3](https://github.com/marvelvarghese/pixelroll/pull/3) |
| PXU1 — Direct uploads | ⚠️ Built; the checks on real accounts are the owner's (below) | this PR |
| PXU2 — Chunked through the Worker | | |
| PXU3 — RUFH and upstream | | |
| PXU4 — Side door and large video processing | | |

## As built
- **PXU-1, the upload.** `photos/uploads` in photos-worker, an UploadSession Durable Object in storage-hub-worker, `sdk.photoUploads`, and `packages/upload-client` for browsers and the CLI. `pixelroll photos upload` uses it for files over 50 MB. The same file started twice is one upload, and a file the library has already is not sent. Fifty unfinished uploads per person.
- **PXU-1, interruptions.** What has arrived is always asked of the storage. Tested by cutting the network before and after requests at random, by two clients sending to one upload, by wrong and overlapping offsets, by restarting the object, and by a cancel that meets the photo being recorded. Every five minutes a cron records what was proven after the client had gone.
- **PXU-1, proof.** Tested with a client that lies about its checksum and a storage that keeps other bytes than it was sent: neither leaves a photo or a file.
- **PXU-1, a check that is cut off.** Each run is counted before it starts, stops after eight minutes and goes on in the next, so a slow or dying storage cannot hold an upload in `checking` for ever.
- **PXU-1, on the edge.** An answer marked `no-store` is no longer kept for replay under an `Idempotency-Key`. Upload addresses would have been stored for a day.
- **PXU-2, S3 and R2.** Files up to 312 GiB, in 16 MiB parts, larger for files over 156 GiB, each at an address signed for that part and its exact length. The suite runs on a real MinIO in CI.
- **PXU-3, Drive and OneDrive.** One session address, sent to in order. Tested on fakes made from the providers' documentation.
- **Until PXU2** a large file goes to a bucket, Drive or OneDrive; other connections are passed over for it.
- **Measured** on one machine, in Cloudflare's runtime (workerd) with Chromium in front and MinIO behind: a 2 GB file from a web page straight to the bucket in 46 seconds, reading back included, and identical byte for byte.

## Open for the owner
- **PXU-2: a real R2 bucket.** Add one on stage, give it a CORS rule (`packages/upload-client/docs/runbook.md`), and send a 2 GB video from a browser. Cloudflare's documentation does not say that presigned addresses work for a part of a multipart upload; S3's does.
- **PXU-3: 1 GB to a real OneDrive and a real Drive.** Needs the OAuth apps of PXH-4 and PXH-6. Look at `via` in the client's progress: `direct` means that the address takes a web page's bytes, `pixelroll` that it does not and the upload went the other way.

## Departures from the design
- The routes are under `/photos/uploads`, not `/storage/uploads`: an upload is somebody's photo before it is a file, and photos-worker is what knows who may add to a library.
- Bytes are sent to an offset, not to a chunk's number. Providers want different sizes, and an offset means the same to all of them and to the IETF draft.
- The Durable Object was PXU-4's. It came with PXU-1, because a direct upload needs its state too.
- The client's checksum can come at the end, so that a client need not read a file twice.
- Only the first copy is made during the upload. The other copies are placement's (PXP).
- An upload straight to the storage has a SHA-256 only when it was read back.
