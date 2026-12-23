# pixelroll-import (PXM) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| PXM0 — the spec | ✅ Shipped with PX0 | [#3](https://github.com/marvelvarghese/pixelroll/pull/3) |
| PXM1 — Adopt existing folders | Built; not yet on stage; 10,000 photos on a real Drive are the owner's to try (below) | |
| PXM2 — Immich server import | | |
| PXM3 — Google Takeout and Picker | | |

## As built
- **PXM-1, adopting a folder.** `POST …/photos/libraries/{lib}/imports` with a connection and a folder. The file index says what is there; each photo and video is read once, to its end, for its hashes, and becomes a photo whose first copy is that file. Placement then makes the other copies its policy wants. Nothing on the connection is moved, renamed or changed; thumbnails go under `.photos/`, or on other storage where the connection only reads.
- **PXM-1, whose file it is.** `photos_adopted_file` names every file taken in this way. Deleting the photo for good, emptying the trash, replacing its file, draining, rebalancing, repairing, changed roles and undoing all leave it where it is; `assets:delete`, `trash:empty` and a replace say how many (`filesLeft`). It moves only when a person moves that file themselves, and it is theirs in the new place too.
- **PXM-1, stopping and going on.** `:cancel`, `:resume`, `:undo` (what was added goes to the trash). Tested by killing the import before and after each of its database calls and requests: it always ended with each file one photo and every file as it was.
- **PXM-1, not in the way.** Reads go at background pace, and an import waits while 200 photos of the library are still to be processed.

## How it was tested
On SQLite with both real Workers, their Durable Objects and the Workflow's steps, against S3 servers in memory. Each protection of the person's file was switched off in turn to see a test fail.

## Open for the owner
- **PXM1: a real Drive.** Needs the OAuth app of PXH-4 with `full` access. Adopt a folder of 10,000 photos, see them in the timeline, and see in Drive that the originals are where they were.

## Departures from the design
- **A Workflow instance does twelve steps and hands over to a new one.** One instance may make 10,000 requests.
- **An import is its starter's alone.** The design does not say who sees one. It shows the names of files in someone's storage.
- **An adopted file is never locked** (Object Lock), because its owner could not delete it any more. A photo whose only copy in the rule's pool is the adopted file has no lock.
- **Undo is by way of the trash**, so that it can itself be undone.
- **A deleted photo's file can be taken in again**: starting a new import of the folder brings it back.
