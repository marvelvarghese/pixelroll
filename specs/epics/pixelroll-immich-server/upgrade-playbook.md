# Moving the pin to another Immich release

A virtual server speaks for one release of Immich (`tooling/immich/pin.json`). Phones update their apps by themselves, so when a new major comes out the clock is running: until the pin moves, an app of that major can back up and is told why it shows nothing else (PXK-13). Start with the first release candidate.

## 1. See what changed

```bash
node tooling/immich/checkout.mjs ~/immich                    # the pinned release
node tooling/immich/checkout.mjs ~/immich-next v5.0.0-rc.0   # the one to move to
node tooling/immich/compare.mjs ~/immich ~/immich-next > /tmp/immich-changes.md
```

It lists, of what the gateway serves or the app calls: operations that went or came, changed fields and permissions, sync streams, and the app's code this gateway was written against. **Read that code.** The API's description does not say what the app does with an answer; the rehearsal below found its one real problem there.

## 2. Run the new suite against today's gateway

```bash
cd tests/immich-conformance && node e2e/suite.mjs ~/immich-next --report /tmp/next-report
```

What fails without a reason is the work to do. A test that upstream took away leaves its line in `expected.json` to be taken out.

## 3. Decide whether the new app can be let in early

If steps 1 and 2 show nothing that breaks the new app against the old API, set `ALSO_APP_MAJORS` (for example `5`) on the gateway, on stage first, and try the new app on a phone. Immich means its app to work with a server one major behind. This buys the time for the rest.

## 4. Move the pin

One pull request:

1. `tooling/immich/pin.json`: tag and commit.
2. `node tooling/immich/operations.mjs ~/immich-next` and `node tooling/immich/contracts.mjs ~/immich-next` write the generated files. The second names a schema that is gone.
3. `PINNED` in `apps/immich-gateway-worker/src/immich/versions.ts`, `featureLevel` with it (`server/src/constants.ts` upstream). New sync types are asked for by the server's version, so the gateway must serve them from the moment it says the new one.
4. `NOTICE`, `packages/contracts/immich/PINNED.md` and `USED-ENDPOINTS.md`.
5. The mappings, until typecheck, tests and the suite are green. `on()` refuses to start with an operation the pinned API does not have, so one that went cannot be forgotten.
6. The simulated phone (`tests/photos-worker/src/immich-phone.ts`): the streams the new app asks for, and what it does with them. Then `SEEDS=1,2,…,30 pnpm test src/immich-phones`.
7. `expected.json`: only what is new and not built, each with its reason.

What catches a step left out: `operations.mjs --check` and `contracts.mjs --check` (2), the attribution check (4), and a test that compares `PINNED` with `pin.json` (3).

**Phones on the old app** are told to update once the new pin is live, and keep backing up. To let them go on for a while, set `ALSO_APP_MAJORS` to the old major in the same deploy, if the suite of the old release still passes:

```bash
node e2e/suite.mjs ~/immich
```

**Phones start again** only if what a line of sync holds has changed. Then take the old places away in a migration (`DELETE FROM immich_sync_ack`), so each phone gets everything once more.

## 5. Release

Stage, then `run.mjs` against it, then a phone: sign in, first sync, a backup, an edit on one device seen on another, a shared link. Then prod.

**Going back** is a revert of the pull request. Sessions, links and places in the feed are in the same tables either way; a phone that already updated is told so again.

## Rehearsal, 2026-12-23

There was no release candidate after v4.0.1, which was two days old. So it was done against Immich's `main` at `c1404a48f30751361513a640122b3201df9e4852`, from which the next release will be cut, and step 1 also between v3.4.3 and v4.0.1, the last major there was.

| Step | Found |
|---|---|
| 1, next release | No operation, permission or sync stream differs. One queue job has another name. Two files of the app's sync changed |
| 1, that code | **After each sync the next app deletes photos whose owner is neither the person nor a partner, and which are in no album.** Photos in a shared library by someone who has since left it would have gone from the phone. They were already missing from today's app's timeline, for the same reason. Fixed: whoever has photos in a library is a partner there |
| 1, v3.4.3 → v4.0.1 | 15 operations gone and 31 new, 3 and 4 of them called by the app; five sync streams gone and two new; nine files of the app to read. The report is readable at that size |
| 2 | The new suite against today's gateway: 230 pass, 166 fail for the recorded reasons, nothing new |
| 4 | Tried in a copy. The schemas, required fields and list of used operations had no tool to write them again, and nothing noticed that they stayed behind: `contracts.mjs` is that tool, and CI runs its check |
| 4 | A server showed the version it was made with, so the console would have gone on asking for the old app. It shows the pinned one now |
| Phones | Two of the three simulated phones now clean up as the next app does. 30 runs ended with every phone the same as the API |

**Not rehearsed:** a real release candidate of a new major, a phone with a newer app, and a deploy. Do step 1 again when v5.0.0-rc.0 is out.
