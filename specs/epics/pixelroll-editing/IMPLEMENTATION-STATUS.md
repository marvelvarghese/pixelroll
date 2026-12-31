# pixelroll-editing (PXE): implementation status

As-built ≠ intent. This file records what actually shipped, and every place the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| PXE0: the spec | Written |  |
| PXE1: nothing is lost | The format (PXE-1) is written. Android written (PXE-3), not tried on a real phone. The rest not begun here |  |
| PXE2: the everyday tools | Android written (PXE-5), not tried on a real phone. The iPhone not begun here |  |
| PXE3: more | Not begun |  |
| PXE4: an eraser that fills in | Not begun |  |

## Android (PXE-3, PXE-5)

- The picture PixelRoll makes stands for its original on the wall, in search and in Locked while it is there; deleting, archiving, locking and favouring are done to both. An album holds what was put in it: an original that was put there shows without its edit.
- What was made before is deleted from the phone, and its backed up copy goes to the library's trash. If PixelRoll may no longer delete it (it was installed anew), it stays as a photo of its own.
- The settings are kept on this phone (table `edited`). They go to the library once it takes them (PXE-2); until then another device sees two photos.
- Colours: sRGB, Display P3 and Adobe RGB stay what they are. Other spaces, and pictures with ten bits, become Display P3 or sRGB with eight. The HDR layer of an Ultra HDR photo is turned and cut along from Android 14 on; before that Android has no way to it, and the picture is made without.
- Size: a photo of more than 50 megapixels is made smaller only where the phone has too little free memory, and the page says so.
- The preview is drawn by the graphics chip from Android 13 on, and by the processor on a smaller picture before that. On a computer the chip's program was within 3 of 255 of the engine for each slider, and further off only for colours that several strong sliders push past white or black, where the engine goes by a table.

## Departures and notes
- **What an iPhone's old edit looks like (PXE-1):** its numbers read as what they were. Opened and saved again, the picture is drawn with the common functions, whose looks and contrast differ a little from the filters of before. A picture that nobody opens again stays as it is.
- **Unknown names (PXE-1):** a slider, a look or a version that a reader does not know is kept, and `isNewerPhotoEdit` says so.
