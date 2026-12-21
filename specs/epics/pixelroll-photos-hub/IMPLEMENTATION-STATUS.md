# pixelroll-photos-hub (PX): implementation status

As-built ≠ intent. This file records what actually shipped, and every place the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| PX0: the spec | ✅ Shipped 2026-12-21 | [#3](https://github.com/marvelvarghese/pixelroll/pull/3) (`4e85fb1`) |
| PX1: the spike | | |
| PX2: the index | | |
| PX3: first library | | |
| PX4: the first virtual Immich server | | |

## Departures from the design
- PX0 shipped under the name PixelRoll; the drafts were written as Skyroll (risk PX-Q).
- PX-F was decided after PX0: connection roles (PXP-19). Distributed storage was planned, then moved to future scope (PXP-20).
