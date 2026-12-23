# pixelroll-placement (PXP) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| PXP0 — the spec | ✅ Shipped with PX0 | [#3](https://github.com/marvelvarghese/pixelroll/pull/3) |
| PXP1 — Policy engine and strategies | Built; not yet on stage | |
| PXP2 — PoolLedger at full breadth | Built; not yet on stage | |
| PXP3 — Scrub and repair | Built; not yet on stage | |
| PXP4 — Drain, rebalance and trash | Built; not yet on stage | |
| PXP5 — Protection: Object Lock, erasure coding, encryption | Built; not yet on stage | |

## As built
- **PXP-1, the policy engine.** `packages/placement` holds it as pure functions. Rules are ordered and the first match wins; a photo no rule matches, and a library without a policy, go by the connections' roles. A policy that is wrong is refused with every problem and where it is. `evaluate` compares the copies a photo has with those it should have, and back-fill, repair, draining and a changed policy are all that one comparison. 3,000 generated worlds are followed until nothing is left to do: none ends with a photo that has no copy.
- **PXP-2, strategies.** Weighted rendezvous (the default), priority fill, balance, two choices and latency, per pool. Adding an n-th connection moves 1/n of new writes to it, within five standard deviations, for n from 2 to 20.
- **PXP-3, the API.** `GET|POST …/storage/pools` and `…/policies`, `GET|PATCH|DELETE` on each, and `POST …/policies/{plc}:dry-run`. Members read; owners and admins change. A library's owner chooses its policy (`PATCH …/photos/libraries/{lib}`), and one policy can be the workspace's default. A dry run shows the newest photos of the libraries the person asking is in, and of no others. `POST …/storage/placement:dry-run` also takes made-up connections, pools and rules. In the SDK: `storagePlacement`, `photos.updateLibrary`.
- **PXP-15, roles and back-fill.** The keeper, one Durable Object per tenant, sees to it that each photo has its copies. A new backup is filled with every photo and thumbnail from before it was added. A backup that becomes a spare gives its copies up, each only after every copy that should stay was checked at its provider; where only one stays, its bytes are read. A photo is looked at again when it becomes a favourite, enters or leaves an album a rule names, grows old, or got fewer copies than it should.
- **PXP-4, the ledger.** Every write to a connection reserves its bytes first, thumbnails included. The provider's quota is an upper bound, topped up with what was written since its reading. Over 90%, a connection is passed over while another can take the file, and `storage.pool.high_water` is in the audit trail once. A copy that is refused goes to the next connection or a spare within the same upload. 500 uploads at once into a nearly full pool filled it to the last file and never went over, checked after every write.
- **PXP-5, short of copies.** The photo itself (`copies.reason`), `GET …/storage/repairs` and storage health say which photos lack a copy and why. They are seen to at once when there is room, or when a provider answers again.
- **PXP-6, scrub.** The weekly run asks each provider about each copy, thumbnails too; the daily one reads 0.5% of the photos in full. A checksum that changed is not taken for damage: the file is read, and if it is the photo the new checksum is written down. Runs go page by page, so their length has no limit. `POST …/storage/scrubs` starts one (owners and admins), and signing in to a connection again starts one for its copies. Each copy found missing or damaged is on record with when it was repaired. One email for each run that found something goes to whoever connected the storage, and says so plainly when no good copy of a photo is left.
- **PXP-7, repair.** What a scrub finds goes into the repair queue: a photo down to its last copy first, favourites before the rest, photos before thumbnails, oldest first. A new copy is written under a new name, proven by the photo's own SHA-256, and only then takes the bad one's place. A source that turns out to be damaged is marked so, and another is used.
- **PXP-8, draining.** `POST …/connections/{con}/drain` empties a connection; the connection says how many copies are left and what the rest wait for. A copy there goes only after the others were checked at their providers. Removal is refused until nothing counts on the connection. It is marked first and asked about after, so a photo that lands meanwhile stops it. `storage.connection.drained` is said once. A connection whose provider is dead can be drained and removed too; its files are then the owner's. 10,000 copies were drained in 224 seconds against servers in memory, and removal was refused all twenty times it was tried on the way.
- **PXP-9, rebalancing.** `POST …/storage/rebalances`, or `…/pools/{pol}:rebalance` for one pool. Nothing moves because a connection was added. A connection over 90% full is taken down to 80% by itself. At most 200 copies are on their way at one time, behind every repair, and `:cancel` leaves what has not begun where it is.
- **PXP-10, trash on each service.** When a photo is deleted for good, its file is moved to `.photos/trash/` on every connection it was on, under the name people know it by, and deleted there after that connection's days (`PATCH …/connections/{con}` `trashDays`, 7 unless set, 0 to 90). The photo is gone from PixelRoll: what the days are for is taking a file out by hand, in the service's own app. The damaged copy a repair replaced, and the file a photo had before it was replaced, go the same way. `POST …/connections/{con}/trash:empty` does not wait. A connection shows how much is in its trash, which counts as used. Thumbnails are deleted at once.
- **PXP-11, Object Lock.** A rule can name one of its pools, a number of days and a mode: `lock: {pool, days, mode}`. Once the photo's copy there was checked at its provider, it is locked for that long from then on, photos from before the rule included. The photo says until when (`copies.lockedUntil`). `governance` can be taken off by an account with a special permission; `compliance` by nobody, so a policy with it needs `acceptCompliance: true`. A rule whose pool has no bucket with Object Lock is refused. When a scrub finds a locked copy gone or changed, somebody deleted or overwrote it at the provider, which still has the locked version: it is brought back, even if no other copy is left.
- **PXP-12, erasure coding.** A rule can keep photos as k+m shards: `erasure: {pool, k, m}`, with `copies: []` or with whole copies beside them. Any k give the photo back; 4+2 takes 1.5 times its size and survives two lost services. A photo is uploaded as two whole copies and cut in the background. The whole ones go only when every shard was read back from its provider and hashes to what the photo was cut into. A lost shard is made again from the others and must come to the same SHA-256. Shards have a table of their own (`photos_shard`), so nothing that counts copies can take a shard for one. Each says in its header what it is part of, and `packages/storage-adapters/join-shards.mjs` joins them with nothing but Node.
- **PXP-14, reads.** The copy that was fastest lately is asked first, and the next only when it fails or has not answered for 400 ms. Before, every copy was asked for every photo, and all but one thrown away. A download that breaks off goes on from another copy at the same byte. Without a whole copy the photo is read from its shards: a part of it from one or two of them, or from k others where one is slow or gone.
- **PXP-13, client-side encryption.** A person can make an encrypted library (`POST …/photos/libraries`, or `PUT …/libraries/{lib}/encryption` while one is empty). The SDK makes the key, wraps it with a passphrase, writes it out as a recovery key, and encrypts photos, thumbnails and metadata before they leave the app. The server keeps the wrapped key, refuses what is not encrypted, and does not run on these photos what would have to read them. Placement treats the files as any others. **Who loses both the passphrase and the recovery key loses the photos**, and nobody can help: `packages/sdk/docs/encrypted-libraries.md` says so, and what the server still knows.

## How it was tested
On SQLite with both real Workers and their Durable Objects, against S3 servers in memory that can be broken. The keeper's work (filling a backup, scrubbing, repairing, emptying a spare, draining, rebalancing, moving to the trash and emptying it, locking, cutting into shards and joining them) is stopped at each request and database call in turn, once before it is done and once after it is done but before the answer arrives. Each time, every photo still had a good copy that a row names, and everything was finished afterwards with no file left that nothing names.

The arithmetic of the shards was tried with every choice of k shards for six codings, and against a second implementation (the join script).

The encryption was tried against Google's Tink for Go in both directions, for files up to 3.5 MB and at each edge of a piece; three files Tink made are kept as test vectors. A second implementation (`packages/sdk/decrypt-photos.mjs`) restores photos from the recovery key alone. The SDK also ran in Chromium: keys, 50 MB there and back, thumbnails. A test looks for the photo, its name, its place, the passphrase and the key in every request, file and row, and finds none.

Moving a file inside a service ran against MinIO, WsgiDAV and Azurite (with the account's key and with a container's token), on this machine and in the storage conformance workflow. Object Lock ran against MinIO, in both modes. For moving a file, Google Drive, Dropbox, OneDrive, Box and pCloud were tried only as our own fakes.

## Open for the owner
- **Real accounts.** Stage has no storage connection, so none of this has run against a real provider. With two connections there: add photos, mark a third connection as backup, and see storage health count no photo short and each photo show one more copy.

- **PXP3 on stage.** Damage or delete one file on a stage connection by hand, `POST …/storage/scrubs`, and see it found, repaired from the other copy, and counted.
- **PXP4 on stage.** Drain a connection with photos on it, see the drain reach its end and only then remove it. Delete a photo for good, find it in `.photos/trash` in the service's own app, and see it gone after the days that were set. Run the conformance suite on a real account of Google Drive, Dropbox, OneDrive, Box and pCloud (`tests/storage-adapters/docs/runbook.md`): moving a file is new there.
- **PXP-11 on a real bucket.** No real bucket was ever locked, and none should be for a test: what is locked has to be paid for until its days are over. Try it with `governance` and one day, on a bucket made for it. Cloudflare R2 has no S3 Object Lock (its bucket locks are set in Cloudflare's own settings), so a rule for R2 is refused.
- **PXP-12 on stage.** With six connections: a policy of 4+2, a photo, and see its shards on all six and no whole file on any. Take two connections away and see it rebuilt.
- **PXP-13 on stage.** Make an encrypted library, add a photo, and try to open its files in the service's own app. Then restore one with the recovery key and `decrypt-photos.mjs`.
- **A review of the encryption by someone from outside** before it is offered to people. It uses only published constructions, but nobody but us has looked at how they are put together.

## Open for the console (PXC)
- Pools, the policy editor with its warnings and dry run, choosing a library's policy, the repair queue and the scrub history have no pages yet, nor have draining's progress, rebalancing, Object Lock and shards in the policy editor (with what they mean in plain words: a compliance lock cannot be undone, shards cannot be opened in the service's own app), and a connection's trash (its days, its size, emptying it). Before a connection with files in its trash is removed, people should be told that those stay in their account. The API and SDK are complete.
- "Pool above high-water mark" is an event (and so a webhook), and `nearlyFull` on the connection. There is no email for it.
- **Encrypted libraries have no pages.** The SDK has all of it (`newLibraryKey`, `openWithPassphrase`, `openWithRecoveryKey`, `photos.uploadEncrypted`, `browserStills`). What the page must do: show the recovery key, have it typed in again and check it before the first upload, and say in plain words that there is no reset. An asset with `encrypted` has to be decrypted before it is shown; its thumbnail route answers with ciphertext.

## Found by review before it shipped
Two reviews by readers who had not written it, one for ways to lose a photo and one for encryption and access. Each finding below was shown with a test first, and has one now (`placement-trouble.test.ts`).

- **One bucket under two names.** If the first name did not answer when the second was connected, one file counted as two copies, and emptying one connection deleted it. Now such a connection is refused until a person says it is another place (`place_unknown`, `separate: true`), and before a copy is deleted, connections that hold a file of the same name are asked whether they are one folder.
- **A connection removed in the middle of a removal.** A copy whose removal has begun still counts on its connection until the photo's other copies were found at their providers.
- **One odd answer from a provider stopped all of a workspace's repairs.** It holds up only the photo it is about.
- **One wrong reading marked a photo's only copy damaged.** It takes two.
- **A connection that lost its files had no room for them**, and one that did not answer held up photos elsewhere. The count is taken again after every survey, and 20 places are kept for photos that lost a copy.
- **Workspaces from before the ledger.** It starts from the count each connection had, which left out thumbnails, and is put right from the rows after the first survey, which the daily scrub starts at the latest. A connection without a limit takes uploads throughout. One whose thumbnails bring it over its owner's limit then takes no more, as it should.
- **No room for a thumbnail.** The photo is kept and shown with its date and place; its pictures are tried again every day for as long as it takes. A video whose short preview had no room plays from the original, and gets none later.
- **A copy that lands while its photo is deleted for good** is deleted again by whoever made it; if the provider refuses at that moment it is noted and tried for a month. One case is left: the copy was cut off before it was finished and its connection does not answer when that is cleaned up. The file then stays, under PixelRoll's folder.
- **Someone's locked photo was named** in the repair queue to others in the library. No more.

Of shards and encryption (`placement-shards.test.ts`, `photos-encryption.test.ts`):

- **Too few connections for all shards.** Such a photo is kept as two whole copies, as when it was uploaded, and these are now repaired and moved off a connection like any others.
- **Encrypted uploads did not get through the public API**: its edge dropped the header they need. The tests had called the Worker behind it.
- **The Immich apps could be given an encrypted library**, and would have sent photos to the server as they are. They never see one now.
- **Reading a video in parts did not notice that its end was missing.** What reaches the end is given out only when it is the end.
- **The recovery script passed over photos kept in pieces**, and said all was well. It puts them together, and says so when it finds nothing.
- **A stop at the wrong moment could leave a plain photo in an encrypted library.** A daily sweep takes it out.
- **AI and encryption** cannot be on for one library.
- What a server that cheats could still do is written down in `packages/sdk/docs/encrypted-libraries.md`.

## Departures from the design
- **One planner, not a Workflow for each job.** The design has a Workflow each for repair, drain and rebalance. They are one comparison with different causes, and two of them planning for one photo at once could each count on a copy the other removes. A Durable Object's alarm gives one planner per tenant, and goes on where it stopped.
- **One ledger per tenant, not per pool.** A connection can be in several pools, and two ledgers would each give out its last bytes.
- **A policy is changed in place** and its version goes up. The design's note had a new row per version, which every library would have had to be moved to.
- **`age_gt_days` counts from when a photo was taken**, not from when it was added.
- **"any" does not mean thumbnails.** They go where their photo goes unless a rule names them; a rule for all photos would otherwise move every thumbnail too.
- **Spread is a preference.** When nothing else can take a copy, two copies may share a provider, and the plan says so (`sharedDomain`): two copies with one provider are better than one copy.
- **A copy that no rule asks for any more stays** until a rebalance. Only copies on a connection being emptied, or on a spare, go by themselves.
- **Scrub finds and the queue repairs.** PX3's scrub repaired each copy where it found it, in the order it came to them. After a service lost everything that would have been a hundred thousand uploads inside one step, and the photo most at risk as likely last as first.
- **A bad copy is not written over.** The good one is written beside it, and the bad file is deleted afterwards.
- **Repairs get a new name** (`<id>-<8 characters>`), so that nothing is written over and a file still waiting to be deleted takes nothing with it.
- **A second connection to the same folder is refused** (`same_place`), found by writing a file through one and looking for it through the others. It would hold no second copy.
- **A change in how many copies a photo has is not in the change feed.** Filling a backup would otherwise send every photo to every phone again.
- **Only what a person deleted goes to the trash.** A copy that a drain, a rebalance or a changed role takes away is deleted at once: the photo is there still, and its other copies were checked at their providers a moment before. In the trash it would go on filling the very connection that is to be relieved.
- **Our own trash folder, not the provider's.** S3, Azure and WebDAV have none, and how long Drive, Dropbox, OneDrive and Box keep theirs is not ours to set.
- **A provider that cannot move a file keeps it where it was** until its days have passed. S3 copies at most 5 GB in one request, so this is where larger videos wait.
- **A lock is on a file, not on a photo.** A locked photo can still be deleted from PixelRoll, and a connection with locked copies can be emptied and removed. PixelRoll forgets the file, and deletes it when its days are over if the connection is still there. Refusing would let one rule keep a person from deleting their own photo for years.
- **One lock for each copy, not a rolling one.** It is not renewed when it ends, and changing the days changes it for copies locked from then on.
- **Shards are not `replica` rows.** The design has `replica.shard_index`. A shard that some query took for a copy could cost a photo its last one, so they are in a table of their own.
- **Cut in the background, not during the upload.** A person does not wait for six services, and an upload that finds one of them down is still two whole copies. It costs reading: a photo is read about three times over while it is cut (once to know the shards' checksums, then in part for each shard).
- **A photo keeps the k and m it was cut with** when the rule's change, unless its shards could never all be placed: then it is cut anew.
- **A rebalance does not move shards.** They go where there is room when they are made, and off a connection that is being emptied.
- **The recovery key is the library's key**, not a second wrapped copy: it still works when the server's part is lost, or PixelRoll is.
- **A library is encrypted from its first photo or not at all.** What was uploaded before would stay readable on the services.
- **The time a photo was taken is not encrypted**, nor its kind and size: the timeline is made from them.
- **`replica.encrypted` is not used.** Whether a photo is encrypted is a fact about the photo (`photos_asset_encryption`), not about a copy.
