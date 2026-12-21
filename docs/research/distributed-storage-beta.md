# Distributed storage (beta): research

*Desk research, 2026-12-21. **Status: future scope.** The owner moved distributed storage out of the plan the same day; this note and the placement design §6 keep it for later. Facts marked "not verified" must be checked in a research spike before they are relied on.*

## The idea
The product owner asked for an opt-in mode in which PixelRoll puts a copy of each photo on **every** connected storage service that has room, and deletes those extra copies when space is needed for another file. A library always keeps at least one copy for sure, and normally the guaranteed copies its roles ask for (one on a primary, one on each backup). Everything beyond that depends on how much free space the services have.

In storage terms, this splits copies into two classes:
- **Guaranteed copies:** the floor. They are placed by the policy and never removed to make room.
- **Extra copies:** best effort. They fill free space and are the first thing evicted under pressure.

## Prior art

### git-annex: a copy floor plus advisory "wanted" content
git-annex separates a hard minimum from a preference. `numcopies` sets how many copies must exist; it defaults to 1, and `drop` checks other repositories so it never goes below that number ([numcopies](https://man.archlinux.org/man/extra/git-annex/git-annex-numcopies.1.en), [drop](https://manpages.ubuntu.com/manpages/jammy/man1/git-annex-drop.1.html)). Each repository also has **preferred content**, which is advisory, and **required content**, which `drop` refuses to violate ([preferred content](https://man.archlinux.org/man/extra/git-annex/git-annex-preferred-content.1.en)). `git annex drop --auto` drops only content a repository does not prefer, and only when enough copies exist elsewhere.

**What we take from it:** guaranteed copies are "required content" with a floor; extra copies are "preferred content" that can be dropped. A drop checks the floor elsewhere first.

### IPFS (Kubo): pinned versus unpinned, collected at a watermark
In Kubo, pinned data is kept and garbage collection deletes all unpinned data. Automatic collection runs when storage reaches `StorageGCWatermark` (default 90%) of `StorageMax`, and only if the daemon runs with `--enable-gc` ([Kubo garbage collection](https://docs.ipfs.tech/how-to/kubo-garbage-collection/)). `StorageMax` is a soft limit: pinned data can exceed it ([forum](https://discuss.ipfs.tech/t/pinned-data-storagemax/9974)). An older report says collection did not trigger once storage was already past `StorageMax` ([kubo#1495](https://github.com/ipfs/kubo/pull/1495)); not verified for current versions.

**What we take from it:** a high-water trigger for eviction, and the rule that protected data is never collected even when over the limit.

### Edge-to-cloud replica eviction
Research systems for the edge evict replicas in least-recently-used order, either reactively when a new item does not fit or proactively past a safe occupancy level, and demote evicted replicas to a parent with more room ([Ermes, arXiv 2609.18924](https://arxiv.org/pdf/2609.18924)). Another scores victims by size times time since last access ([arXiv 2606.30563](https://arxiv.org/pdf/2606.30563)).

**What we take from it:** evict on demand first; score victims by size and how recently they were read; prefer assets that have many extra copies, so no single photo loses all its extras first.

### Best-effort replica balancing
SUSE Storage (Longhorn) has a best-effort replica balancing mode and a disk-pressure threshold that migrates replicas once a disk passes a set percentage ([docs](https://documentation.suse.com/cloudnative/storage/1.10/en/high-availability/automatic-replica-balancing.html)). It rebalances rather than deletes below a floor, but it shows the same idea of acting on a pressure threshold.

## Provider behaviour that shapes the design
- **Google Drive trash counts toward quota.** Trashed files count toward storage until permanently deleted. Moving a file to trash does not free space, so evictions must call a permanent delete (`files.delete`) or empty the trash (`files.emptyTrash`). Trash empties itself after 30 days ([Google Drive API: delete](https://developers.google.com/workspace/drive/api/guides/delete), [files.emptyTrash](https://developers.google.com/drive/api/v3/reference/files/emptyTrash), [help](https://support.google.com/drive/answer/2375102?hl=en)).
- **Quota figures lag.** Google says storage can take up to 48–72 hours to update after large deletions ([University of Michigan KB citing Google](https://teamdynamix.umich.edu/TDClient/30/Portal/KB/Article/10026/Google-Storage-Usage-Not-Decreasing-After-Deleting-Data)). PoolLedger must trust its own accounting over the provider's reading.
- **Dropbox, OneDrive, WebDAV and S3/R2:** whether deleted files keep counting toward quota (version history, recycle bin) is not verified.

## Design consequences (recorded in the placement design §6)
1. Two replica classes, `guaranteed` and `extra`; only guaranteed copies count as protection.
2. A hard floor: never evict a guaranteed copy, and never leave an asset with fewer than one verified copy.
3. Evict on demand inside PoolLedger's reservation, with 2% headroom, before refusing a write.
4. Victim order: most extra copies first, then largest, then least recently viewed.
5. Permanent delete for evictions; verify a guaranteed copy within the scrub window first.
6. Fill only below a low-water mark (80%), and a per-connection cooldown (24 h) after an eviction, to avoid fill/evict loops.
7. Honest labels: "2 guaranteed + 3 extra", and a beta warning.

## Open questions for a future research spike
- Delete and quota semantics for Dropbox, OneDrive, WebDAV and S3/R2 (versioning, recycle bins).
- API call and egress cost of filling every connection, per provider, for a 50k-photo library.
- Whether the filler should copy originals, thumbnails, or both, under each provider's rate limits.
- Provider terms on using free tiers this way (grand risk PX-M).
- Whether a "spare" role should be needed for distributed storage, or every non-primary connection takes part.

*Nothing here is legal advice.*
