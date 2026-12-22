# Immich endpoints the pinned app calls

Pinned: **Immich v4.0.1** (app and server, released 2026-12-21; see `PINNED.md`). Derived by PX-6 from the app's source at that tag (`mobile/lib`), matched against the server's OpenAPI spec (`open-api/immich-openapi-specs.json`, 303 operations). Generated list: `used-endpoints.json` (under `endpoints`; its `$comment` is the upstream header, see NOTICE).

## How this was found, and what it does not cover

The plan asked for the official app signed in against a stub server with every call recorded. That needs the app on a phone, so this probe reads the app instead: every call of a generated API method (`.<operationId>(`) and every raw HTTP path in `mobile/lib`. A path the app builds at run time from a server answer would be missed; the phone run in PX4's done-when (the user signs the app in to a stage virtual server) is the check on this list.

## Answers to the spike's questions

- **Chunked uploads? No.** One multipart `POST /assets` per file (`assetData` plus form fields), retried once on a dropped connection. A 413 is shown to the user, so the large-uploads epic's side door (design §2.3) is the answer for big files.
- **Must ids be UUIDs? Yes, on the wire.** The spec types every id as `uuid` (`SyncAssetV2.id`, `AssetResponseDto.id`, `LoginResponseDto.userId`). PixelRoll ids are `<prefix>_<ULID>`; a ULID is 128 bits, so the gateway presents each id as the UUID with the same 16 bytes and maps it back losslessly (immich-server design §2). The prefix is recovered from the route (an asset id on `/assets/{id}`).
- **Timeline: the v4 app does not call `/timeline/buckets` or `/assets/bulk-upload-check`.** It builds its timeline locally from the sync stream, and de-duplicates by hashing on the device. PX4's "timeline buckets" item is still needed for the web, not for the app; the sync stream is the app's critical path.
- **Sync maps onto the native change feed.** `POST /sync/stream` asks for typed streams (`AuthUsersV2`, `UsersV1`, `AssetsV2`, `AssetExifsV1`, `AssetEditsV1`, `AssetMetadataV1`, `PartnersV1`, `PartnerAssetsV2`, `PartnerAssetExifsV1`, `AlbumsV3`, `AlbumUsersV1`, `AlbumAssetsV2`, `AlbumAssetExifsV1`, `AlbumToAssetsV1`, `MemoriesV2`, `MemoryToAssetsV2`, `StacksV1`, `PartnerStacksV1`, `UserMetadataV1`, `PeopleV1`) and gets JSON lines, each with an `ack` token; `POST /sync/ack` stores acks per session, `DELETE /sync/ack` resets types. The native `change` table (design §1.2) is one ordered feed per tenant with `entity` and `op`; the gateway filters it by type, renders Immich's row shapes, and encodes `<type>|<change id>` as the ack, stored in `device_cursor` (one row per device and type). A `SyncResetV1` line tells the app to drop its local copy, which the gateway sends when a cursor is older than the feed's retention.
- **Server info.** `GET /server/version` gates sync features (`syncAuthUsersV2`, album pinning, `syncMemoriesV2`): the gateway reports the pinned version so the app picks the v4 stream types. `/server/config` and `/server/features` are deprecated in the spec but still called.

## Operations the app calls (generated API)

| Group | Method | Path | operationId | Lands in | Native mapping |
|---|---|---|---|---|---|
| Activities | GET | `/activities` | `getActivities` | PXK2 | album activity (comments, likes) on the native album API |
| Activities | POST | `/activities` | `createActivity` | PXK2 | album activity (comments, likes) on the native album API |
| Activities | DELETE | `/activities/{id}` | `deleteActivity` | PXK2 | album activity (comments, likes) on the native album API |
| Albums | POST | `/albums` | `createAlbum` | PXK2 | `/photos/albums` (PXA) |
| Albums | DELETE | `/albums/{id}` | `deleteAlbum` | PXK2 | `/photos/albums` (PXA) |
| Albums | PATCH | `/albums/{id}` | `updateAlbumInfo` | PXK2 | `/photos/albums` (PXA) |
| Albums | DELETE | `/albums/{id}/assets` | `removeAssetFromAlbum` | PXK2 | `/photos/albums` (PXA) |
| Albums | PUT | `/albums/{id}/assets` | `addAssetsToAlbum` | PXK2 | `/photos/albums` (PXA) |
| Albums | DELETE | `/albums/{id}/user/{userId}` | `removeUserFromAlbum` | PXK2 | `/photos/albums` (PXA) |
| Albums | PUT | `/albums/{id}/users` | `addUsersToAlbum` | PXK2 | `/photos/albums` (PXA) |
| Assets | DELETE | `/assets` | `deleteAssets` | PX4 | `/photos/assets` (PX-16, PXA) |
| Assets | PATCH | `/assets` | `updateAssets` | PX4 | `/photos/assets` (PX-16, PXA) |
| Assets | PUT | `/assets/metadata` | `updateBulkAssetMetadata` | PX4 | `/photos/assets` (PX-16, PXA) |
| Assets | GET | `/assets/{id}` | `getAssetInfo` | PX4 | `/photos/assets` (PX-16, PXA) |
| Assets | PATCH | `/assets/{id}` | `updateAsset` | PX4 | `/photos/assets` (PX-16, PXA) |
| Assets | DELETE | `/assets/{id}/edits` | `removeAssetEdits` | PX4 | `/photos/assets` (PX-16, PXA) |
| Assets | GET | `/assets/{id}/edits` | `getAssetEdits` | PX4 | `/photos/assets` (PX-16, PXA) |
| Assets | PUT | `/assets/{id}/edits` | `editAsset` | PX4 | `/photos/assets` (PX-16, PXA) |
| Authentication | POST | `/auth/change-password` | `changePassword` | PX4 | identity sessions; OAuth through identity OIDC; PIN and locked folder: PXK |
| Authentication | POST | `/auth/exchange` | `exchangeAuthCode` | PX4 | identity sessions; OAuth through identity OIDC; PIN and locked folder: PXK |
| Authentication | POST | `/auth/login` | `login` | PX4 | identity sessions; OAuth through identity OIDC; PIN and locked folder: PXK |
| Authentication | POST | `/auth/logout` | `logout` | PX4 | identity sessions; OAuth through identity OIDC; PIN and locked folder: PXK |
| Authentication | POST | `/auth/pin-code` | `setupPinCode` | PX4 | identity sessions; OAuth through identity OIDC; PIN and locked folder: PXK |
| Authentication | POST | `/auth/session/lock` | `lockAuthSession` | PX4 | identity sessions; OAuth through identity OIDC; PIN and locked folder: PXK |
| Authentication | POST | `/auth/session/unlock` | `unlockAuthSession` | PX4 | identity sessions; OAuth through identity OIDC; PIN and locked folder: PXK |
| Authentication | GET | `/auth/status` | `getAuthStatus` | PX4 | identity sessions; OAuth through identity OIDC; PIN and locked folder: PXK |
| Authentication | POST | `/auth/validateToken` | `validateAccessToken` | PX4 | identity sessions; OAuth through identity OIDC; PIN and locked folder: PXK |
| Authentication | POST | `/oauth/authorize` | `startOAuth` | PX4 | identity sessions; OAuth through identity OIDC; PIN and locked folder: PXK |
| Authentication | POST | `/oauth/callback` | `finishOAuth` | PX4 | identity sessions; OAuth through identity OIDC; PIN and locked folder: PXK |
| Config (public) | GET | `/public/config` | `getPublicConfig` | PX4 | gateway-local: server config from the immich_server row |
| Libraries | POST | `/libraries/{id}/validate` | `validate` | PXK2 | read-only views of the server's libraries |
| Partners | POST | `/partners` | `createPartner` | PXK2 | `partner` (design §1.2) |
| Partners | DELETE | `/partners/{id}` | `removePartner` | PXK2 | `partner` (design §1.2) |
| Partners | PUT | `/partners/{id}` | `updatePartner` | PXK2 | `partner` (design §1.2) |
| Passkeys | GET | `/passkeys` | `searchPasskeys` | PXK | identity (passkeys are not in the baseline: answer an empty list) |
| Passkeys | DELETE | `/passkeys/{id}` | `deletePasskey` | PXK | identity (passkeys are not in the baseline: answer an empty list) |
| Passkeys | PATCH | `/passkeys/{id}` | `updatePasskey` | PXK | identity (passkeys are not in the baseline: answer an empty list) |
| People | PATCH | `/people/{id}` | `updatePerson` | PXK2 | `person` behind the AI flags |
| Search | GET | `/search/cities` | `getAssetsByCity` | PXK2 | `/photos/search` (metadata, PXA; smart search: AI epic) |
| Search | GET | `/search/explore` | `getExploreData` | PXK2 | `/photos/search` (metadata, PXA; smart search: AI epic) |
| Search | POST | `/search/metadata` | `searchAssets` | PXK2 | `/photos/search` (metadata, PXA; smart search: AI epic) |
| Search | POST | `/search/smart` | `searchSmart` | PXK2 | `/photos/search` (metadata, PXA; smart search: AI epic) |
| Search | GET | `/search/suggestions` | `getSearchSuggestions` | PXK2 | `/photos/search` (metadata, PXA; smart search: AI epic) |
| Server | GET | `/server/config` | `getServerConfig` (deprecated) | PX4 | gateway-local: version, features, ping, media types, storage from pool quotas |
| Server | GET | `/server/features` | `getServerFeatures` (deprecated) | PX4 | gateway-local: version, features, ping, media types, storage from pool quotas |
| Server | GET | `/server/media-types` | `getSupportedMediaTypes` | PX4 | gateway-local: version, features, ping, media types, storage from pool quotas |
| Server | GET | `/server/ping` | `pingServer` | PX4 | gateway-local: version, features, ping, media types, storage from pool quotas |
| Server | GET | `/server/storage` | `getStorage` | PX4 | gateway-local: version, features, ping, media types, storage from pool quotas |
| Server | GET | `/server/version` | `getServerVersion` | PX4 | gateway-local: version, features, ping, media types, storage from pool quotas |
| Sessions | POST | `/sessions` | `createSession` | PXK | immich_session |
| Shared links | GET | `/shared-links` | `getAllSharedLinks` | PXK2 | `shared_link` (design §1.2) |
| Shared links | POST | `/shared-links` | `createSharedLink` | PXK2 | `shared_link` (design §1.2) |
| Shared links | DELETE | `/shared-links/{id}` | `removeSharedLink` | PXK2 | `shared_link` (design §1.2) |
| Shared links | PATCH | `/shared-links/{id}` | `updateSharedLink` | PXK2 | `shared_link` (design §1.2) |
| Stacks | DELETE | `/stacks` | `deleteStacks` | PXK2 | `stack` |
| Stacks | POST | `/stacks` | `createStack` | PXK2 | `stack` |
| Stacks | GET | `/stacks/{id}` | `getStack` | PXK2 | `stack` |
| Sync | DELETE | `/sync/ack` | `deleteSyncAck` | PX4 | the native change feed (`changes`, `changes:ack`) and device_cursor |
| Sync | POST | `/sync/ack` | `sendSyncAck` | PX4 | the native change feed (`changes`, `changes:ack`) and device_cursor |
| Tags | GET | `/tags` | `getAllTags` | PXK2 | `tag` / `asset_tag` |
| Tags | PUT | `/tags` | `upsertTags` | PXK2 | `tag` / `asset_tag` |
| Tags | PUT | `/tags/assets` | `bulkTagAssets` | PXK2 | `tag` / `asset_tag` |
| Tags | DELETE | `/tags/{id}/assets` | `untagAssets` | PXK2 | `tag` / `asset_tag` |
| Trash | POST | `/trash/empty` | `emptyTrash` | PXK2 | `/photos/trash` (PXA) |
| Trash | POST | `/trash/restore` | `restoreTrash` | PXK2 | `/photos/trash` (PXA) |
| Trash | POST | `/trash/restore/assets` | `restoreAssets` | PXK2 | `/photos/trash` (PXA) |
| Users | GET | `/users/me` | `getMyUser` | PX4 | identity profile (`users/me`); preferences: config |
| Users | GET | `/users/me/preferences` | `getMyPreferences` | PX4 | identity profile (`users/me`); preferences: config |
| Users | POST | `/users/profile-image` | `createProfileImage` | PX4 | identity profile (`users/me`); preferences: config |
| Views | GET | `/view/folder` | `getAssetsByOriginalPath` | PXK2 | folder view over `original path` (import epic keeps it) |
| Views | GET | `/view/folder/unique-paths` | `getUniqueOriginalPaths` | PXK2 | folder view over `original path` (import epic keeps it) |

## Raw HTTP the app sends

| Group | Method | Path | How the app calls it | Lands in | Native mapping |
|---|---|---|---|---|---|
| Assets | POST | `/assets` | multipart: `assetData` file + `deviceAssetId`, `deviceId`, `fileCreatedAt`, `fileModifiedAt`, `isFavorite`, `duration`, optional `livePhotoVideoId`, `metadata`, `visibility` | PX4 | `POST /photos/uploads` (PX-16); one request per file, not chunked; a 413 is shown to the user |
| Assets | GET | `/assets/{id}/thumbnail?size=&edited=` | image URL builder | PX4 | thumbnail derivative (PX-14), served through the edge |
| Assets | GET | `/assets/{id}/original?edited=` | image URL builder | PX4 | read-first replica (PX-3) |
| Assets | GET | `/assets/{id}/video/playback` | video viewer | PXK2 | video_preview derivative (Media Transformations) |
| Users | GET | `/users/{id}/profile-image` | avatar widgets | PX4 | identity avatar, or a 404 the app tolerates |
| Sync | POST | `/sync/stream` | raw HTTP, `Accept: application/jsonlines+json`, body `SyncStreamDto {types, reset}` | PX4 | the native change feed, rendered as JSON lines per type |
| Realtime | GET | `/socket.io (websocket)` | socket.io client: server version and live events | PXK3 | none yet: the app works without it (it polls on resume) |

## PX4 subset

What sign-in, backup and the timeline need (design §2.3 PX4 groups, corrected by this probe): `auth/login`, `auth/logout`, `auth/validateToken`, `auth/status`, `oauth/authorize`, `oauth/callback`, `public/config`, `server/version|features|config|ping|media-types|storage`, `users/me`, `users/me/preferences`, `POST /assets`, `GET /assets/{id}`, thumbnail and original, `sync/stream`, `sync/ack` (POST, DELETE). Everything else lands in PXK.
