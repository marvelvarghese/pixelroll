# pixelroll-editing (PXE): implementation status

As-built ≠ intent. This file records what actually shipped, and every place the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| PXE0: the spec | Written |  |
| PXE1: nothing is lost | PXE-1, the format, and PXE-2, the library, are written, the iPhone's part of it too. Not tried on a real iPhone |  |
| PXE2: the everyday tools | the iPhone's tools and PXE-8, the browser, are written. Not tried on a real iPhone |  |
| PXE3: more | Not begun |  |
| PXE4: an eraser that fills in | Not begun |  |

## Departures and notes
- **What an iPhone's old edit looks like (PXE-1):** its numbers read as what they were. Opened and saved again, the picture is drawn with the common functions, whose looks and contrast differ a little from the filters of before. A picture that nobody opens again stays as it is.
- **Unknown names (PXE-1):** a slider, a look or a version that a reader does not know is kept, and `isNewerPhotoEdit` says so.
- **Where the edited picture is (PXE-2):** it is an asset of its own, hidden behind its photo as the moving half of a live photo is, and `photos_picture_edit` (`photos_index_023`) says which photo's it is, with the settings and a revision. So storing, checking, moving and deleting it needed nothing new, and a rebuild of the table of derivatives, whose kinds are fixed, was not needed.
- **Copies (PXE-2):** the design counted copies of the original only. The picture has a count of its own, never added to the photo's: it is kept in as many copies as any file, since a phone made it and the library cannot make it again by itself.
- **Who gets the original (PXE-2):** the people whose library it is in, at `…/original`. For a partner, somebody in an album or a visitor of a link, the photo is the edited picture, and they are not told that it was edited: what was cut off may have been cut off for a reason. A ZIP holds the picture as well.
- **Live photos (PXE-2):** the movement is of the original, so an edited live photo is shown as a still. It moves again when the edit is taken back.
- **Immich's apps (PXE-2):** they show the edited picture on the wall and in a photo. What they download is the original, whose checksum they know the photo by.
- **What the browser draws with (PXE-8):** its own graphics (WebGL 2) and no library, so nothing was added to `NOTICE`. The sums are those of the format, point by point, and the browser tests hold a saved picture against them. A photo is drawn in pieces, so that one of 50 MP does not have to fit on the chip at once. Where a browser cannot hold all of its points, the picture is kept a little smaller, and the page says so.
- **What a browser cannot do (PXE-8):** it edits only what it can open. HEIC opens in Safari and not in Chrome or Firefox, and the page then points to the phone's app. The edited picture has no date, place or camera in its file, since the canvas knows none; the library keeps them with the photo, whose original has them. The extra light of an HDR photo is lost in the edited picture, and the page says so while something was changed.
- **Colours (PXE-8):** a photo that says it has wide colours is worked on and kept in Display P3, any other in sRGB. Other profiles, as Adobe RGB, are converted to the nearer of the two.
- **Pasting (PXE-8):** an edit is copied onto other photos in the apps only.

## The iPhone

- The edited picture stays with Apple's Photos, which keeps the original and can take it back (Revert). PixelRoll sends that picture beside the original (PXE-2) once the library has the photo: at once, or without Wi-Fi when "Only on Wi-Fi" is off. Not on the test server.
- An edit of another phone or of the web is shown as the library has it, not as Apple's Photos has it, and Edit, Copy edits and Paste edits go on from it. Done writes the picture to Apple's Photos too. Nothing is written there by itself: Apple asks each time, and nobody would know why. For ten minutes after an edit its whole picture is loaded in place of the small ones, which may not be made yet: the library does not say so.
- If the library has another edit by the time this phone's comes, that one stays and is shown. This phone's picture is still in Apple's Photos. A line says so.
- An edit that Apple's Photos or another app made is not sent: the library has the original, as before.
- Free up space leaves out a photo whose edit the library does not have yet, and one that was edited somewhere else.
- A Live Photo that was edited somewhere else is shown as a still.
