# pixelroll-editing (PXE): implementation status

As-built ≠ intent. This file records what actually shipped, and every place the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| PXE0: the spec | Written |  |
| PXE1: nothing is lost | PXE-1, the format, PXE-2, the library, and PXE-3, Android, are written. Android not tried on a real phone. The iPhone not begun here |  |
| PXE2: the everyday tools | PXE-5, Android, and PXE-8, the browser, are written. Android not tried on a real phone. The iPhone not begun here |  |
| PXE3: more | Not begun |  |
| PXE4: an eraser that fills in | Not begun |  |

## Android (PXE-3, PXE-5)

- An edited photo is one photo: on the wall, in search, in albums and in Locked. While its original is not in the library, the picture PixelRoll made stands for it, and deleting, archiving, locking and favouring are done to both. Once it is, the photo of the library is shown, with the picture that is on the phone.
- The picture is never sent as a photo of its own. It goes beside its original (PXE-2) when that is in the library: at once, or without Wi-Fi when "Only on Wi-Fi" is off. Not on the test server.
- An edit of another phone or of the web is shown as the library has it, and Edit goes on from it. Where the phone does not have the original, it is fetched for that. For ten minutes after an edit its whole picture is loaded in place of the small ones, which may not be made yet: the library does not say so.
- If the library has another edit by the time this phone's comes, that one stays, and this phone's picture becomes a photo of its own. A line says so.
- What was made before is deleted from the phone. If PixelRoll may no longer delete it (it was installed anew), it stays as a photo of its own. When an edited photo is locked, the picture leaves the phone once the library has it.
- An original that is deleted from the library for good takes the edit with it; the picture that is still on the phone is not sent again.
- Colours: sRGB, Display P3 and Adobe RGB stay what they are. Other spaces, and pictures with ten bits, become Display P3 or sRGB with eight. The HDR layer of an Ultra HDR photo is turned and cut along from Android 14 on; before that Android has no way to it, and the picture is made without.
- Size: a photo of more than 50 megapixels is made smaller only where the phone has too little free memory, and the page says so.
- The preview is drawn by the graphics chip from Android 13 on, and by the processor on a smaller picture before that. On a computer the chip's program was within 3 of 255 of the engine for each slider, and further off only for colours that several strong sliders push past white or black, where the engine goes by a table.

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
