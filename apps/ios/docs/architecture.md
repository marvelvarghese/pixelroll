# ios: architecture

## One database
The phone's own database (`Store.swift`, SQLite) is what every page shows and what every change goes to first. PhotoKit is read into it when the app comes up and when the library changes (`Phone.swift`); the server is read into it from the change feed (`Sync.swift`). No page waits for either, and none asks whether there is a connection.

| Table | Holds |
|---|---|
| `local` | the phone's photos: when, where, camera, description, archived or locked, and how far each is in the library |
| `remote` | a copy of the library |
| `pending` | what was done and not told to the server: one worker sends it in order. Of two changes of one thing the later counts, and one that is taken back before anybody heard of it is nothing |
| `album`, `album_photo` | albums of the phone and of the library |
| `tiny` | a very small picture of each photo, so that no tile is ever empty |
| `look` | the full-text table that search uses |

A photo that is on the phone and in the library is one photo. The checksum says so; for an app that was just installed, `Phone.match` reads the files whose moment fits one in the library.

The small pictures of what is only on storage are fetched ahead, the newest 3,000, but not over a line that costs. A photo that leaves the phone through Free up space leaves a picture of 2,000 pixels and one for the wall behind, where iOS does not clear them away.

## What moves
Everything a finger can catch is a `Mover`: numbers on springs, drawn on every frame, that can be stopped in mid-air and go on with the finger's speed. The sums (`Motion.swift`, `Wall.swift`) are in the engine and tested there.

The wall is a scroll view with tiles of its own and not a collection view, which the design proposed: the pinch needs two layouts with live tiles at once, and photos that make room in one movement, and both are the same code this way. `WallLayout` says where everything is; `TileHost` shows as much of it as is on the screen.

Menus, sheets, and albums that grow out of their cover are the system's own. The bar at the bottom is not (`MainBar`): it is one piece that turns from the tabs into years, months and all while somebody goes through the wall, and into the search field, and the system's tab bar can only be there or not.

## The backup
iOS sends photos itself while the app is closed (`Uploads/`, from iOS 26.1). It needs the whole library and a real phone: a simulator refuses it. `Backup.swift` sends what is left while the app is open and when iOS gives it time: files over 90 MB, and everything where the extension may not run. What has arrived is asked of the server, never remembered.

iOS turns every upload task into a resumable upload of the IETF's draft. The server speaks it, but must be told the size, since `api-edge` does not hand on `Content-Length`: the extension therefore says `Upload-Length`. The app's own requests are plain ones.

## Rules
- The session is in the keychain, for this phone only, and goes to PixelRoll's address only. Requests to a person's storage carry nothing.
- Safe means proven copies, as many as the library wants. What could not be checked is said as that.
- Keys for a storage are in memory while they are being connected, and nowhere else.
- The place of a photo is looked up on the phone.
- Nothing is logged.
- Locked photos open with the phone's own lock, and the page shuts when the app leaves the screen. Where somebody wants it they go into Apple's Hidden album too, which no app can look into while it is locked. So the app first makes a copy it can show, in protected files that no backup of the phone has: the whole photo, or a picture as large as the screen once storage has the photo, checked. The original never leaves Apple's library; a photo that was hidden is marked in `local`, so that it is not taken for deleted.
- What is only in the library is found by place and camera on the phone: the server is asked once for each (`assets:view`), and again when the feed says that it changed. The table is `about`.
- Deleting shows Apple's own question, every time, so the app asks nothing before it. A photo that is also in the library goes to the library's trash with it, for 30 days in both places. Whether that is right is one of the design's open questions.
