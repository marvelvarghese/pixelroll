# ios

PixelRoll's own app for iPhones, in Swift: a photos app first, which needs no account and no connection. Behind the account picture it backs up to the person's own storage, frees up space, and shares.

- `Engine/`: a Swift package with what needs no phone, and so is tested without one: the wall's layout and pinch, the springs, what is picked, the database with its search and its waiting changes, the API, the session, and uploads that go on after a cut. The server's side is a port of `apps/android/engine`.
- `App/`: the app. UIKit for the wall (`WallView.swift`), the photo (`Viewer.swift`) and what moves (`Mover.swift`); SwiftUI for the other pages.
- `Uploads/`: the extension with which iOS itself sends photos while the app is closed.
- `Shared/`: what both need: the database's place, the account, the session in the keychain.
- `UITests/`: what a person does, on a simulator, with a picture of every step.

It is never deployed, and a merge publishes nothing. The bundle id `app.pixelroll.ios` and the group `group.app.pixelroll.ios` are placeholders until the owner has an Apple developer account.

## Depends on

- **api-edge**: PixelRoll's public API, over HTTPS; the shapes are those of **contracts**, written again in `Engine/Sources/Engine/Models.swift`.
- The person's own storage, at addresses the API gives for one part each.
- The table of towns of **places** (GeoNames, CC BY 4.0, see `NOTICE`), packed again as `Engine/Sources/Engine/Resources/towns.bin`.

No other service is contacted, and there is no third-party code: no analytics, no crash reports. The typeface is Mona Sans (`OFL.txt`).

## Depended on by

Nobody. `UITests/Together.swift` runs against the local server of **photos-worker-tests**.

## Not there yet

On the server, but not in this app: inviting people, imports, computers at home, more libraries and rules for copies, storage other than Cloudflare R2, Immich servers, AI services, a partner's photos among one's own, stacks and tags. Not on the server either: notifications.

Seen only on a simulator, or never: the upload extension, Live Photos, haptics, and how smooth it is. Whether Apple lets the app take a photo out of the Hidden album again while that album is locked is not known; where it does not, the photo is back in PixelRoll and a line says to unhide it in Photos. There is no Undo after Apple's question for deleting; the phone's Recently deleted has them for 30 days.
