# photos-worker-tests: runbook

`pnpm --filter @saas/photos-worker-tests test`. A failure names the route or probe; fix the worker, not the test.

## On stage

`API_URL=https://… node tests/photos-worker/stage/groups.mjs [group]` walks every group of the native photos API as the stage test user, and as a shared link's visitor. No storage is connected there, so nothing is uploaded; it leaves nothing behind. Run it after a deploy of photos-worker.

`API_URL=https://… node tests/photos-worker/stage/placement.mjs [group]` does the same for storage policies, pools, repairs, scrubs and rebalances. It changes nothing. Run it after a deploy of storage-hub-worker.

`API_URL=https://… node tests/photos-worker/stage/uploads.mjs [group]` does it for large uploads, the resumable-upload draft and camera folders, and checks that the internal routes are closed to the outside. It changes nothing. On prod, where the test user cannot sign in, `OUTSIDE_ONLY=1` asks only the last.

`API_URL=https://… node tests/photos-worker/stage/imports.mjs [group]` does it for imports: what can be imported from, and every refusal that needs no storage. With `OUTSIDE_ONLY=1` it signs nobody in and asks only that nobody gets in, so it runs on prod too.

`API_URL=https://… node tests/photos-worker/stage/agents.mjs` pairs a real home agent from this machine, adds an empty folder of it as storage where none is connected, removes both and leaves nothing behind. It needs Go. Run it after a deploy of storage-hub-worker or api-edge, and before a release of the agent: nothing else reaches the Workers over HTTPS. `OUTSIDE_ONLY=1` is for prod, as above.

## Large uploads in Cloudflare's runtime

`node tests/photos-worker/e2e/uploads.mjs [--size-mb 200] [--case direct|closed|killed|worker|dav|draft|tus|camera]` runs photos-worker and storage-hub-worker in workerd, with Chromium in front and real servers behind: a file sent straight to a bucket, to a bucket closed to web pages, after the browser was killed, through PixelRoll, to WebDAV, and by two clients of the resumable-upload draft that are not ours. It checks that what is stored is the same byte for byte. It needs:

- MinIO on `http://127.0.0.1:9000` (`S3_URL`), started with `MINIO_ROOT_USER=conformance MINIO_ROOT_PASSWORD=conformance-secret MINIO_API_CORS_ALLOW_ORIGIN='*'` and a bucket `conformance`
- a WebDAV server on `http://127.0.0.1:9910` (`DAV_URL`), with the user and password `conformance` and `conformance-secret`
- Playwright's Chromium

The storage conformance workflow shows how to start the servers. CI does not run this.

## A real home agent

`node tests/photos-worker/e2e/agent.mjs [--case pairing|network|storage|large|ml|video]` builds the agent and runs it as a process against api-edge, storage-hub-worker and photos-worker in workerd: pairing, killing it, a second copy, a cut and a dead line, revoking. `storage` runs the adapters' conformance suite through the agent on a local folder and, where they are installed (`apt-get install samba openssh-server`), on Samba and OpenSSH, then keeps a photo there. `large` moves 2 GB each way and kills the agent in the middle. `ml` finds a face with an Immich machine-learning server that only the agent reaches: a stand-in with a real one's answers, or a real one at `ML_URL` (Immich's `immich-machine-learning` image). `video` generates a video (`VIDEO_MB`, 2048) with ffmpeg, uploads it to a folder at home, has the agent work on it, and kills it half way. It needs Go. CI does not run it.

## The resumable-upload draft against a server

`tests/photos-worker/interop/resumable.mjs` is a client written from the draft alone. Its first lines show how to point it at a deployed API or at a virtual Immich server. That server needs a connected storage, and the file it sends stays there as a photo.

`SEEDS=99` before the test command runs more random days in `photos-devices.test.ts`; CI runs three.
