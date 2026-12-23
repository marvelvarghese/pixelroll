# pixelroll-placement (PXP) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| PXP0 — the spec | ✅ Shipped with PX0 | [#3](https://github.com/marvelvarghese/pixelroll/pull/3) |
| PXP1 — Policy engine and strategies | Built; not yet on stage | |
| PXP2 — PoolLedger at full breadth | Built; not yet on stage | |
| PXP3 — Scrub and repair | | |
| PXP4 — Drain, rebalance and trash | | |
| PXP5 — Protection: Object Lock, erasure coding, encryption | | |

## As built
- **PXP-1, the policy engine.** `packages/placement` holds it as pure functions. Rules are ordered and the first match wins; a photo no rule matches, and a library without a policy, go by the connections' roles. A policy that is wrong is refused with every problem and where it is. `evaluate` compares the copies a photo has with those it should have, and back-fill, repair, draining and a changed policy are all that one comparison. 3,000 generated worlds are followed until nothing is left to do: none ends with a photo that has no copy.
- **PXP-2, strategies.** Weighted rendezvous (the default), priority fill, balance, two choices and latency, per pool. Adding an n-th connection moves 1/n of new writes to it, within five standard deviations, for n from 2 to 20.
- **PXP-3, the API.** `GET|POST …/storage/pools` and `…/policies`, `GET|PATCH|DELETE` on each, and `POST …/policies/{plc}:dry-run`. Members read; owners and admins change. A library's owner chooses its policy (`PATCH …/photos/libraries/{lib}`), and one policy can be the workspace's default. A dry run shows the newest photos of the libraries the person asking is in, and of no others. `POST …/storage/placement:dry-run` also takes made-up connections, pools and rules. In the SDK: `storagePlacement`, `photos.updateLibrary`.
- **PXP-15, roles and back-fill.** The keeper, one Durable Object per tenant, sees to it that each photo has its copies. A new backup is filled with every photo and thumbnail from before it was added. A backup that becomes a spare gives its copies up, each only after every copy that should stay was checked at its provider; where only one stays, its bytes are read. A photo is looked at again when it becomes a favourite, enters or leaves an album a rule names, grows old, or got fewer copies than it should.
- **PXP-4, the ledger.** Every write to a connection reserves its bytes first, thumbnails included. The provider's quota is an upper bound, topped up with what was written since its reading. Over 90%, a connection is passed over while another can take the file, and `storage.pool.high_water` is in the audit trail once. A copy that is refused goes to the next connection or a spare within the same upload. 500 uploads at once into a nearly full pool filled it to the last file and never went over, checked after every write.
- **PXP-5, short of copies.** The photo itself (`copies.reason`), `GET …/storage/repairs` and storage health say which photos lack a copy and why. They are seen to at once when there is room, or when a provider answers again.

## How it was tested
On SQLite with both real Workers and their Durable Objects, against S3 servers in memory that can be broken. The keeper's work (filling a backup, repairing, emptying a spare) is stopped at each request and database call in turn, once before it is done and once after it is done but before the answer arrives. Each time, every photo still had a good copy that a row names, and everything was finished afterwards with no file left that nothing names.

## Open for the owner
- **Real accounts.** Stage has no storage connection, so none of this has run against a real provider. With two connections there: add photos, mark a third connection as backup, and see storage health count no photo short and each photo show one more copy.

## Open for the console (PXC)
- Pools, the policy editor with its warnings and dry run, choosing a library's policy, and the repair queue have no pages yet. The API and SDK are complete.
- "Pool above high-water mark" is an event (and so a webhook), and `nearlyFull` on the connection. There is no email for it.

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
- **A copy went on the strength of one that was not read.** With two others of which one was enough, one that did not answer and one that was damaged without its provider saying so, the good copy was deleted. When only one of the others answers and is good, its bytes are read before it counts. Found while the next epics were reviewed.
- **Someone's locked photo was named** in the repair queue to others in the library. No more.

## Departures from the design
- **One planner, not a Workflow for each job.** The design has a Workflow each for repair, drain and rebalance. They are one comparison with different causes, and two of them planning for one photo at once could each count on a copy the other removes. A Durable Object's alarm gives one planner per tenant, and goes on where it stopped.
- **One ledger per tenant, not per pool.** A connection can be in several pools, and two ledgers would each give out its last bytes.
- **A policy is changed in place** and its version goes up. The design's note had a new row per version, which every library would have had to be moved to.
- **`age_gt_days` counts from when a photo was taken**, not from when it was added.
- **"any" does not mean thumbnails.** They go where their photo goes unless a rule names them; a rule for all photos would otherwise move every thumbnail too.
- **Spread is a preference.** When nothing else can take a copy, two copies may share a provider, and the plan says so (`sharedDomain`): two copies with one provider are better than one copy.
- **A copy that no rule asks for any more stays** until a rebalance. Only copies on a connection being emptied, or on a spare, go by themselves.
- **Repairs get a new name** (`<id>-<8 characters>`), so that nothing is written over and a file still waiting to be deleted takes nothing with it.
- **A second connection to the same folder is refused** (`same_place`), found by writing a file through one and looking for it through the others. It would hold no second copy.
- **A change in how many copies a photo has is not in the change feed.** Filling a backup would otherwise send every photo to every phone again.
