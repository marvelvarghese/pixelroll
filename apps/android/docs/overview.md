# android

PixelRoll's own app for Android phones, in Kotlin and Compose. It backs up photos and videos of any size to the person's storage, with the app closed, and shows the library. The plan is `specs/epics/pixelroll-mobile-app/`.

- `engine/`: what needs no phone, and so is tested without one. The API, uploads that go on after a cut, what counts as safe, and sorting the keys somebody pastes.
- `app/`: the app. `backup/` runs with nothing of the app open, `data/` keeps what is known, `ui/` is the pages.

It is never deployed, and a merge publishes nothing.

## Depends on

- **api-edge**: PixelRoll's public API, over HTTPS; the shapes are those of **contracts**, written again in `engine/.../Models.kt`.
- The person's own storage, at addresses the API gives for one part each.

No other service is contacted: no analytics, no crash reports, no Google services.

## Depended on by

Nobody. **photos-worker-tests** has the local server its device test runs against.
