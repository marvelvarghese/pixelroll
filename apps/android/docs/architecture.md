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

## Rules
- The session goes to PixelRoll's address only. Requests to a person's storage carry nothing.
- Safe means proven copies, as many as the library wants (`Safety.kt`). What could not be checked is said as that.
- Nothing is logged. `scripts/check.mjs` holds the sources and the permissions to a list.
- No code of another project's app is here.

## The wall
Every row is a day's name or up to a row's worth of photos, found by its number, so that any month is one step away in a library of any size (`Rows`).
