# pixelroll-on-the-phone (PXF): implementation status

As-built ≠ intent. This file records what actually shipped, and every place the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| PXF0: the spec | Written |  |
| PXF1: cleanup and trips | The rules and the website are here (PXF-5); the phones' pages are in the apps' own branches (PXF-1 to PXF-4) |  |
| PXF2: search by what is in a photo | Not begun |  |
| PXF3: people | Not begun |  |

## Departures

- **One set of rules (PXF-5).** What can go and what is a journey is written once, in `packages/contracts/src/photo-tidy.ts`, and the phones have it in Swift and Kotlin, tested with the samples made from it. Apple's own score for blur is left out: it would answer differently from Android.
- **Exact copies on the website are in two libraries.** A library has a file once, so there is a second one only where somebody has two libraries. The one in a library that others are in stays.
- **Blurry photos and near copies are not on the website.** They need the picture, and no picture is opened for this. The page says that the apps find them.
- **"Kept" is known to the server only where it was said to it.** A photo somebody kept, or a journey they said no to, on a phone can come up on the website once more, and the other way round.
- **Screenshots by name:** how Android, macOS and Windows call them in the languages most people have; an iPhone's by its size, PNG and no camera. Others are not found.
- **A journey is found among the 100,000 newest photos with a place**, and up to 1,000 of one can be taken out by hand.
