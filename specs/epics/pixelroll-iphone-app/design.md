# pixelroll-iphone-app: design

Refines `look.md` of PXN for the iPhone. How the app is put together is in `apps/ios/docs/architecture.md`, once its branch is merged.

## 1. What is the iPhone's
- **The library is Apple's.** The app reads it, favourites, edits, hides and deletes through PhotoKit, and never keeps the only copy of a photo.
- **The index is the app's:** one SQLite database that holds what the phone has and what the library has. Search, the wall, albums and what waits to be sent come from it, so no screen waits for a server.
- **No code of others.** The model of PXF, if it comes, is the first exception and has its own decision.

## 2. Locked, and Apple's Hidden album
- An app may mark a photo hidden (`PHAssetChangeRequest.isHidden`). It then leaves Apple's library, albums and widget, and iCloud Photos does the same on the person's other devices.
- While Apple's lock on that album is on, which it is at first, no app is given hidden photos, whatever it asks for. PixelRoll could then not show what it has just locked.
- So the order is: a proven copy in storage, or a second copy in the app's own protected files; then hide; then keep the row with a mark that it was hidden by us, so that reading the library again does not forget it.
- Taking a photo out of the app's sight must never be the same act as taking it out of Apple's library.

## 3. The server
Nothing new. Locked is `visibility: "locked"`; place, camera and kind are in the change feed (`FeedAsset.exif`, `geo`, `kind`) and only have to be kept.

## 4. A test version
An app that talks to stage sends no photo and takes no storage key, because stage gives its sign-in code to whoever asks (PXN-L). Pages that would do either are there, are off, and say why.

## 5. Out of scope
iPad layouts beyond what the wall does by itself, a Mac app, a watch app, widgets, notifications from the server.
