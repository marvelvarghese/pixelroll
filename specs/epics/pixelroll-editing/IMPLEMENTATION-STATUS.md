# pixelroll-editing (PXE): implementation status

As-built ≠ intent. This file records what actually shipped, and every place the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| PXE0: the spec | Written |  |
| PXE1: nothing is lost | PXE-1, the format, is written |  |
| PXE2: the everyday tools | Not begun |  |
| PXE3: more | Not begun |  |
| PXE4: an eraser that fills in | Not begun |  |

## Departures and notes
- **What an iPhone's old edit looks like (PXE-1):** its numbers read as what they were. Opened and saved again, the picture is drawn with the common functions, whose looks and contrast differ a little from the filters of before. A picture that nobody opens again stays as it is.
- **Unknown names (PXE-1):** a slider, a look or a version that a reader does not know is kept, and `isNewerPhotoEdit` says so.
