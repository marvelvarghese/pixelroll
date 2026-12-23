# photos-worker-tests: runbook

`pnpm --filter @saas/photos-worker-tests test`. A failure names the route or probe; fix the worker, not the test.

## On stage

`API_URL=https://… node tests/photos-worker/stage/groups.mjs [group]` walks every group of the native photos API as the stage test user, and as a shared link's visitor. No storage is connected there, so nothing is uploaded; it leaves nothing behind. Run it after a deploy of photos-worker.

`API_URL=https://… node tests/photos-worker/stage/placement.mjs [group]` does the same for storage policies, pools, repairs, scrubs and rebalances. It changes nothing. Run it after a deploy of storage-hub-worker.

`API_URL=https://… node tests/photos-worker/stage/uploads.mjs [group]` does it for large uploads, the resumable-upload draft and camera folders, and checks that the internal routes are closed to the outside. It changes nothing. On prod, where the test user cannot sign in, `OUTSIDE_ONLY=1` asks only the last.

## Large uploads in Cloudflare's runtime

`node tests/photos-worker/e2e/uploads.mjs [--size-mb 200] [--case direct|closed|killed|worker|dav|draft|tus|camera]` runs photos-worker and storage-hub-worker in workerd, with Chromium in front and real servers behind: a file sent straight to a bucket, to a bucket closed to web pages, after the browser was killed, through PixelRoll, to WebDAV, and by two clients of the resumable-upload draft that are not ours. It checks that what is stored is the same byte for byte. It needs:

- MinIO on `http://127.0.0.1:9000` (`S3_URL`), started with `MINIO_ROOT_USER=conformance MINIO_ROOT_PASSWORD=conformance-secret MINIO_API_CORS_ALLOW_ORIGIN='*'` and a bucket `conformance`
- a WebDAV server on `http://127.0.0.1:9910` (`DAV_URL`), with the user and password `conformance` and `conformance-secret`
- Playwright's Chromium

The storage conformance workflow shows how to start the servers. CI does not run this.

## The resumable-upload draft against a server

`tests/photos-worker/interop/resumable.mjs` is a client written from the draft alone. Its first lines show how to point it at a deployed API or at a virtual Immich server. That server needs a connected storage, and the file it sends stays there as a photo.

`SEEDS=99` before the test command runs more random days in `photos-devices.test.ts`; CI runs three.
