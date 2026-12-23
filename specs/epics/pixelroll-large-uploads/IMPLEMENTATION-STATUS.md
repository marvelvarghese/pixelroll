# pixelroll-large-uploads (PXU) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| PXU0 — the spec | ✅ Shipped with PX0 | [#3](https://github.com/marvelvarghese/pixelroll/pull/3) |
| PXU1 — Direct uploads | ⚠️ Live since 2026-12-23, never used with a real storage account: those checks are the owner's (below) | [#67](https://github.com/marvelvarghese/pixelroll/pull/67), for PXU1 to PXU4 |
| PXU2 — Chunked through the Worker | ⚠️ Live; the check on a real Dropbox is the owner's (below) | [#67](https://github.com/marvelvarghese/pixelroll/pull/67) |
| PXU3 — RUFH and upstream | ⚠️ Live; an upload by the draft on stage needs a storage there, and the message to Immich is the owner's to send (below) | [#67](https://github.com/marvelvarghese/pixelroll/pull/67) |
| PXU4 — Side door and large video processing | ⚠️ Live; needs a real cloud account, and a home agent, to be seen whole (below) | [#67](https://github.com/marvelvarghese/pixelroll/pull/67) |

## Seen on stage and prod, 2026-12-23
- **Seen on stage** after the deploy of #67 (e512c5d), with `tests/photos-worker/stage/uploads.mjs`, which failed on every new route before it: the routes for large uploads, the resumable-upload draft and camera folders are there and refuse what they should, nobody gets in without a session, and an upload is refused with `no_connections` because no storage is connected. The checks of the photos API's groups and of placement still pass.
- **Seen on stage and prod:** the internal routes (what ends when someone leaves the workspace, and the home agents' video jobs) cannot be reached from outside, by their path or a way round it. On stage that was tried signed in too.
- **Seen on stage, PXA-4:** a fragmented MP4 gets an icon with the reason `refused_9412`, and an ordinary one its thumbnail.
- **Not seen:** a byte of a large file stored, a copy or a move, and so **the fix that nothing is written over**. Stage has no storage. That fix is shown on real MinIO, WsgiDAV and Azurite servers and on fakes of the others. On prod nobody can sign in for a check, so there only health and the closed routes were looked at.

## As built
- **PXU-1, the upload.** `photos/uploads` in photos-worker, an UploadSession Durable Object in storage-hub-worker, `sdk.photoUploads`, and `packages/upload-client` for browsers and the CLI. `pixelroll photos upload` uses it for files over 50 MB. The same file started twice is one upload, and a file the library has already is not sent. Fifty unfinished uploads per person.
- **PXU-1, interruptions.** What has arrived is always asked of the storage. Tested by cutting the network before and after requests at random, by two clients sending to one upload, by wrong and overlapping offsets, by restarting the object, and by a cancel that meets the photo being recorded. Every five minutes a cron records what was proven after the client had gone.
- **PXU-1, proof.** Tested with a client that lies about its checksum and a storage that keeps other bytes than it was sent: neither leaves a photo or a file.
- **PXU-1, a check that is cut off.** Each run is counted before it starts, stops after eight minutes and goes on in the next, so a slow or dying storage cannot hold an upload in `checking` for ever.
- **PXU-1, on the edge.** An answer marked `no-store` is no longer kept for replay under an `Idempotency-Key`. Upload addresses would have been stored for a day.
- **PXU-2, S3 and R2.** Files up to 312 GiB, in 16 MiB parts, larger for files over 156 GiB, each at an address signed for that part and its exact length. The suite runs on a real MinIO in CI.
- **PXU-3, Drive and OneDrive.** One session address, sent to in order. Tested on fakes made from the providers' documentation.
- **PXU-4, going on.** A browser killed in the middle of an upload, and opened again, sent the rest from its last part: checked with a real Chromium, directly to a bucket and through PixelRoll. One part is in memory at a time. When a part is refused, the storage is asked what it still has, so an upload it has forgotten ends at once and is started again by the client.
- **PXU-5, every provider.** Dropbox, Box (from 20 MB), Azure and Nextcloud through their own upload sessions. Plain WebDAV, pCloud and small files on Box in parts under `.pixelroll/uploads/`, put together at the end, up to 2 GB. The suite runs on real MinIO, WsgiDAV and Azurite servers, and on fakes of the others.
- **PXU-6, the resumable-upload draft** (draft-ietf-httpbis-resumable-upload-16, interop version 11): on the native API, `POST …/libraries/{lib}/assets` with `Upload-Complete`, then `HEAD`, `PATCH` and `DELETE` on the upload; on a virtual Immich server, `/api/uploads` as v4.0.1 defines it. What Immich asks of its own server is checked here in tests of our own.
- **PXU-7, other people's clients.** A client written from the draft alone cuts its connection in the middle of a request, goes on from what `HEAD` says, and is refused when it leaves a gap or sends another file than it announced. It ran in Cloudflare's runtime against a bucket and a WebDAV server, and through the Immich surface. tus-js-client 4.3.1, which speaks an earlier version of the draft, stopped and went on too.
- **PXU-8, camera folders.** A 300 MB video put in a folder on a WebDAV server became one photo in a bucket in 18 seconds, in Cloudflare's runtime, identical byte for byte. It is fetched in parts over as many alarms as it takes, goes on after a failure from where it was, and leaves nothing when the file changes or goes meanwhile.
- **PXU-8, the 413.** It names the way that works, in words. `docs/large-videos.md` explains it to people.
- **PXU-8, large copies.** Copies and moves over 2 GB, which the transfer engine refused. Tested by cutting the queue and the session off at each of their first 30 database calls: and by losing the answer to each of a move's last steps: the source goes only when nothing is left that could take the copy away.
- **PXU-8, nothing is written over.** A copy or move of any size, small ones included, is written only if its name is free at the moment it lands, and is deleted again only if it is still the file we wrote. Otherwise the file is left and the transfer's error says so. Before this, a file that somebody put under the name while a copy ran was lost. Tested with a file that appears just before the last request, on every provider's fake and in two sizes, and the refusal itself on real MinIO, WsgiDAV and Azurite servers. When the answer to that last request is lost, the bytes decide whose file is there. Photo uploads were never affected: their names hold our own ids.
- **Fixed on the way.** When the transfer queue's loop failed while a file was under way, its retry started the same file a second time beside the first. It waits for what it started now.
- **With placement (PXP).** A large upload goes where its library's policy says, and the keeper makes its other copies, over 2 GB too. Its space is reserved from the start and counts as used once, when the photo is recorded. Tested with placement's own cutting tests, with every copy made to go the way of a large one: stopped at every third request and database call, before and after it, no photo was ever without a good copy and nothing was left behind.
- **With placement: a file sent straight to Drive or OneDrive** is proven by the SHA-1 they report, so nobody read it and its SHA-256 is not known. A copy of one is checked against the SHA-1 the photo was uploaded with, and has a SHA-256 from then on. The same is done before it is cut into shards, and whenever placement reads the copy to check it.
- **With placement: encrypted libraries** refuse a large file at its start, by the draft and from a camera folder too, and once more when it would be recorded.
- **With placement: locks.** The copy of a large upload is locked as any other is, and one made in its place later is locked until the same date.
- **With placement: shards alone.** A photo's shards are read before one of its whole copies goes, unless another whole copy answers and is as it was.
- **With several Immich servers (PXK).** A request about some libraries only is told of no upload to another library, nor of its camera folders, and cannot go on with, cancel or remove one. The test that asks every route about another library's photos asks these too.
- **PXU-9, videos for an agent.** Jobs with leases, and the routes an agent's server uses. Tested with a stand-in for the agent.
- **Measured** on one machine, in Cloudflare's runtime (workerd) with Chromium in front and MinIO behind: a 2 GB file from a web page straight to the bucket in 46 seconds, reading back included, and identical byte for byte. 1 GB through PixelRoll to the bucket took 50 seconds, and 1 GB to a WebDAV server 62 seconds, both identical too.

## Open for the owner
- **Before anything you care about is connected:** connect an empty folder or bucket first, with files you have elsewhere too. Copy a file onto a name that is taken there, and see that the file that was there stays.
- **PXU-2: a real R2 bucket.** Add one on stage, give it a CORS rule (`packages/upload-client/docs/runbook.md`), and send a 2 GB video from a browser. Cloudflare's documentation does not say that presigned addresses work for a part of a multipart upload; S3's does.
- **PXU-3: 1 GB to a real OneDrive and a real Drive.** Needs the OAuth apps of PXH-4 and PXH-6. Look at `via` in the client's progress: `direct` means that the address takes a web page's bytes, `pixelroll` that it does not and the upload went the other way.
- **PXU-5: 1 GB to a real Dropbox.** Needs the app of PXH-5. The same for Box, Nextcloud, Azure and pCloud, whose large uploads were tested on fakes or emulators only.
- **PXU-7: the draft against stage.** Connect a storage there, then run `tests/photos-worker/interop/resumable.mjs` against the API and against a virtual Immich server.
- **PXU-8: a phone's camera upload.** Turn it on in OneDrive or Dropbox, add the folder, and send a video over 100 MB. It needs the accounts of PXH-5 and PXH-6 with full access. Look at whether the cloud's app keeps the original bytes: if it does, the Immich app stops trying to send that video.
- **PXU-9: a real thumbnail** needs the home agent (PXG-7).
- **PXU-8: writing over on real accounts.** Dropbox's `add`, Box's answer to a commit under a taken name, and Nextcloud's `Overwrite: F` for chunks follow the documentation or our reading of it, and were not tried on the real thing.
- **Files over 4 GB are not read again.** Decide whether reading them in pieces, over several alarms, is worth building (see the departures). Until then nobody should be promised that PixelRoll reads such a file to check it.
- **PXU-7: tell Immich and tus-js-client.** `upstream.md` has the text for each. Nothing was sent.

## Departures from the design
- The routes are under `/photos/uploads`, not `/storage/uploads`: an upload is somebody's photo before it is a file, and photos-worker is what knows who may add to a library.
- Bytes are sent to an offset, not to a chunk's number. Providers want different sizes, and an offset means the same to all of them and to the IETF draft.
- The Durable Object was PXU-4's. It came with PXU-1, because a direct upload needs its state too.
- The client's checksum can come at the end, so that a client need not read a file twice.
- Only the first copy is made during the upload. The other copies are placement's (PXP).
- An upload straight to the storage has a SHA-256 only when it was read back.
- Parts are the size the provider wants (8 to 32 MiB), and up to 50 MB of them go in one request. A fixed 50 MB chunk would have to be held in memory whole.
- Azure takes no bytes straight from a browser: an address that may write a block may also replace the whole file.
- Plain WebDAV and pCloud have no way to go on with a half-sent file, so every byte travels three times there, and a file may have at most 2 GB: putting it together is one request that has to fit in one alarm.
- Nextcloud forgets an upload that is idle for a day; the upload then starts again.
- There is no interim 104 answer: a Worker cannot send one. A client that wants to be able to go on starts with an empty request.
- With the draft, up to one part of a file (8 to 32 MiB) can wait in the UploadSession object, because a client may stop at any byte and is promised that what was acknowledged is kept. It is gone when the part is whole or the upload ends. Nothing else of anyone's file is kept by PixelRoll.
- `max-append-size` is 95 MiB, because Cloudflare refuses a request over 100 MB. Immich's own server has no such limit, so a client that ignores it fails here with 413.
- Immich's `PUT /uploads/{id}/sidecar` is not built: PixelRoll keeps no sidecar files yet.
- There was no client from Immich to test with: its pull request changes the server only.
- **A file over 100 MB never reaches PixelRoll**, so the 413 with the hint is seen only for files between 95 and 100 MB. Above that Cloudflare answers, in its own words. Changing those needs a paid plan and a domain of the product's own.
- The side door does not match a file to a failed app upload, because PixelRoll never hears of one. It takes every file in the folder that the app could not have sent.
- Files the app can send are left to it, even when they are in the camera folder: a cloud's app may convert what it uploads, and that would be a second photo.
- The photo gets its own copies, and the file in the camera folder is not counted as one: its owner may delete it at any time.
- Nothing runs on a GPU: that would cost money. A video waits for a home agent.
- A copy from an agent has at most 95 MB, because it arrives in one request.
- A large copy that turns out damaged at the destination is left there when its transfer fails, because it cannot be told from a file someone else put under that name. A small one is deleted, if it is still the one we wrote.
- **A small window remains** where a storage ignores the request not to overwrite. That can be an S3-compatible service (Backblaze B2 does not document the header) or a plain WebDAV server. PixelRoll looks at the name right before the last request, and a file that appears between the two would be written over. The same holds for an empty file on OneDrive: Graph documents no way to refuse a taken name for a file sent in one request, and an upload session takes no file of 0 bytes.
- A multipart upload whose very first answer is lost is known to the bucket alone. It holds no bytes. R2 ends it after a week; S3 only with a lifecycle rule, which the bucket's owner sets.
- **An encrypted library takes no file over 95 MB.** Its apps would have to encrypt in parts, and what they sent could be checked only once it was whole. PXP-13's format allows it; nobody asked for it yet.
- **A file over 4 GB is not read again to check it.** Reading one has to end in one alarm. Its provider's size and checksum are still compared in every weekly run; damage the provider does not report would not be seen. Emptying a connection of such files relies on that checksum too, for the last copy as well, and an ETag says only that nobody wrote to the file. Where a storage gives no checksum, the copies stay and the drain waits. Reading them in pieces over several alarms would settle both; it is not built. A locked file of that size that was deleted at its provider is brought back, but not one that was written over. A run that reads everything takes 4 GB a page.
- **A file over 2 GB is not cut into shards**, because that reads it several times in one alarm. Where its policy asks for shards alone it is kept whole, on two connections, and so takes more room than the rule says. A dry run of the policy shows it.
- On pCloud a copy that meets a taken name lands beside it under another name for a moment, and is then deleted.
