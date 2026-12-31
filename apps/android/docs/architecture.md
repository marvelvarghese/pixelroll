# android: architecture

## The backup
`Backup.run` is the one loop: look what is new on the phone, take the newest photo that is not in the library, work out its SHA-1, send it, note it, and go on until there is none. It may be stopped at any moment. What was sent is asked of the server, never remembered.

| Started by | With | When |
|---|---|---|
| A new photo | a content trigger of our own (`NewPhotos.kt` says why), then expedited work | seconds later, where Android has time to give |
| A network again | the same work, waiting for one | as Android says |
| Every four hours, and hourly on the charger | periodic work | also after a restart; it looks at everything itself, because a trigger can be lost |
| "Back up now" | a user-initiated job; before Android 14 a foreground service | at once |

The automatic backup uses no foreground service: Google Play allows none for it. It asks for no exemption from battery saving and no exact alarm.

Videos over 200 MB wait for the charger unless "Back up now" was pressed or the choice was switched off.

## What is kept on the phone
- One SQLite file: the phone's photos with their checksum and where each is in the library, and a copy of the library from the change feed. All of it can be found again.
- The session, sealed with a key in Android's Keystore. With it, from a server that knows phones, the token that renews it: the session is for an hour, `Session.kt` gets the next one, one at a time, and keeps it before it is used. The phone's own backup is off.
- Keys for a storage are in memory while they are being connected, and nowhere else. The clipboard is emptied after a secret was pasted, and the page cannot be photographed.

## Locked
`Db` marks what is locked, in the library's copy and on the phone's files, and every other list leaves it out. The server hears of it like of any change, and what came into the library by another way is locked there afterwards.

No Android app can hide a photo from the others: it can only take the file off the phone. `takeOff` (ui/Locked.kt) does that the way "Free up space" does (`freeUp`), for photos that the server has locked too, and writes down first what each file was called, where it stood and its checksum (`put_away`). `PutBack` (data/Locked.kt) brings the original back from the library under that name; it is shown only when its checksum is the same. So at every moment there is the file, or a copy that the server found a minute before.

The page opens with Android's own question for the phone's lock, cannot be photographed, and is shut when the app leaves the screen.

## Looking for photos
All of it is on the phone, and no server is asked. `Known` (data/Known.kt) brings beforehand what there is to find: of the library's photos the place, camera, words and tags with the change feed's photos, 500 at a time; of what only the phone has, the place and camera out of each file, once. Towns are named from the server's own list (`packages/places`, GeoNames), which the build puts into the app; `TownsTest` holds the two to the same answers. `Db.find` looks through it.

## Rules
- The session goes to PixelRoll's address only. Requests to a person's storage carry nothing.
- Safe means proven copies, as many as the library wants (`Safety.kt`). What could not be checked is said as that.
- Nothing is logged. `scripts/check.mjs` holds the sources and the permissions to a list.
- No code of another project's app is here.

## The wall
`wall/` is what is drawn and moved: photos, the photo on the whole window, bars, menus, sheets and the editor. It knows no Android, no database and no server; `ui/` gives it those. One canvas draws a wall, so that a photo costs a picture and not a view.

- `Plan` says where every photo is at one size, with the same numbers at every size. All sizes are laid out at once, away from the screen, because a pinch needs the next one immediately.
- During a pinch two sizes lie on top of each other, and the photo between the fingers has the same place in both. Rows go on beside the window as words do in a line, so nothing is empty. `Plans.furthest` is the smallest size that still fills the window, and there is no going past it.
- `Body` is numbers on springs that a finger can catch at any moment, and that go on with its speed.
- `Bar` is the one bar at the bottom: the tabs, and the round button that grows into the search field.
- `Side` is the card at the left, with years, months, what is shown and which end is the newest.

`data/Changes.kt` does what somebody asks for at once and sends it when there is a network, in order.
