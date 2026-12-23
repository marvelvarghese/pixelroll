# photos-worker-tests: runbook

`pnpm --filter @saas/photos-worker-tests test`. A failure names the route or probe; fix the worker, not the test.

## On stage

`API_URL=https://… node tests/photos-worker/stage/groups.mjs [group]` walks every group of the native photos API as the stage test user, and as a shared link's visitor. No storage is connected there, so nothing is uploaded; it leaves nothing behind. Run it after a deploy of photos-worker.

`API_URL=https://… node tests/photos-worker/stage/placement.mjs [group]` does the same for storage policies, pools, repairs, scrubs and rebalances. It changes nothing. Run it after a deploy of storage-hub-worker.

`SEEDS=99` before the test command runs more random days in `photos-devices.test.ts`; CI runs three.
