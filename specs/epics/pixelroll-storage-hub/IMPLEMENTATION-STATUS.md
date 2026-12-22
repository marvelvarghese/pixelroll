# pixelroll-storage-hub (PXH) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| PXH0 — the spec | ✅ Shipped with PX0 | [#3](https://github.com/marvelvarghese/pixelroll/pull/3) |
| PXH1 — Adapter contract and S3 at full breadth | ⚠️ Shipped 2026-12-22; the check on real R2 and B2 buckets is the owner's (below) | [#41](https://github.com/marvelvarghese/pixelroll/pull/41), [#42](https://github.com/marvelvarghese/pixelroll/pull/42) |
| PXH2 — Drive, Dropbox, OneDrive, WebDAV | ⚠️ Built; the checks on real accounts are the owner's (below) | [#43](https://github.com/marvelvarghese/pixelroll/pull/43), [#44](https://github.com/marvelvarghese/pixelroll/pull/44), [#45](https://github.com/marvelvarghese/pixelroll/pull/45), and this PR |
| PXH3 — Governor, health and management | | |
| PXH4 — File index and transfers | | |
| PXH5 — Second-wave providers | | |

## As built
- **PXH1.** `packages/storage-adapters` holds the contract, the S3 and Google Drive adapters PX3 built (moved from storage-hub-worker), streaming hashes, `writeStream`, and the conformance suite, which has no test framework in it. The suite runs in Jest on fakes and in the Storage conformance workflow on a real MinIO built from its pinned source. S3 has multipart uploads, presigned URLs, and presets for twelve services. `:probe` checks the credential, quota, latency and a write, and stores each result.
- **Fixed on the way.** Any member of a workspace, a viewer included, could add, change and remove storage connections; the design says owner or admin, and that is now enforced. Drive's rate-limit and storage-full answers (both 403) are told apart from a permission error, and a Drive key over 124 bytes no longer fails.

- **PXH-4, Google Drive.** Files over 5 MB go through a resumable upload. The change list feeds the file index. `app` access (`drive.file`) sees only PixelRoll's files; `full` access, chosen when connecting, adds `drive.readonly`: it lists and reads the rest of My Drive by folder path and still changes only PixelRoll's own files.
- **PXH-4, custody for every OAuth provider.** One connect flow with PKCE and a single-use state; a provider is one entry in `storage-oauth-providers.ts`. Migration 210 moves credentials to `integrations_storage_grants`, which keeps the access token encrypted, so a provider is not asked for a new one on every call, and lets one caller refresh at a time, because OneDrive and Box replace the refresh token on each use. A provider that is down is no longer reported as a grant that was taken back.
- **PXH-5, Dropbox.** Upload sessions, the change list, quota (a team's shared space too) and `content_hash`, which Dropbox also checks on arrival. The adapter knows a file by its lower-cased path, because deletions are reported only that way.
- **PXH-6, OneDrive.** Personal and work or school accounts through Microsoft Graph. Files go to PixelRoll's folder under Apps; full access adds read-only permission for the rest. Upload sessions, the change list, quota and `quickXorHash`. The access token is sent to Graph only.
- **PXH-7, WebDAV.** Presets for Nextcloud, ownCloud, Synology and Koofr build the address from a server name. Large files are streamed under a temporary name and moved into place whole. Nextcloud is asked to hash what it wrote, which proves a copy; elsewhere a copy is proven by reading it back. The suite runs on a real WsgiDAV in CI. Forms for typed-in credentials are now built from the provider's manifest.

## Open for the owner
- **PXH1: R2 and B2 on stage.** On the console's Storage page add one R2 and one B2 bucket with a cap set, then press Check on each. R2 needs the account ID and an R2 API token with Object Read & Write on the bucket; B2 needs the region and an application key. No secret or redirect URI has to be set up first.
- **PXH-4: Google Drive on stage and prod.** In Google Cloud, enable the Drive API and register a Web application OAuth client with the redirect URIs `https://pixelroll-api-edge-stage.cookpool.workers.dev/ingress/google-drive/callback` and `https://pixelroll-api-edge-prod.cookpool.workers.dev/ingress/google-drive/callback`. Then `orun secrets set GOOGLE_DRIVE_CLIENT_ID` and `GOOGLE_DRIVE_CLIENT_SECRET` with `--env stage` and `--env prod`, and redeploy integrations-worker. `full` access uses a restricted scope: until Google verifies the app, it works for the client's listed test users only.
- **PXH-5: Dropbox on stage and prod.** In the Dropbox App Console create a Scoped access app of type App folder, with the permissions `account_info.read`, `files.metadata.read`, `files.content.read` and `files.content.write`, and the redirect URIs `https://pixelroll-api-edge-stage.cookpool.workers.dev/ingress/dropbox/callback` and `https://pixelroll-api-edge-prod.cookpool.workers.dev/ingress/dropbox/callback`. Set `DROPBOX_CLIENT_ID` (the app key) and `DROPBOX_CLIENT_SECRET` per environment, and redeploy integrations-worker. For "read the whole Dropbox", register a second app of type Full Dropbox the same way and set `DROPBOX_FULL_CLIENT_ID` and `DROPBOX_FULL_CLIENT_SECRET`.
- **PXH-6: OneDrive on stage and prod.** In Microsoft Entra register an app for "Accounts in any organizational directory and personal Microsoft accounts", with Web redirect URIs `https://pixelroll-api-edge-stage.cookpool.workers.dev/ingress/onedrive/callback` and `https://pixelroll-api-edge-prod.cookpool.workers.dev/ingress/onedrive/callback`, the delegated Microsoft Graph permissions `Files.ReadWrite.AppFolder`, `Files.Read`, `offline_access`, `openid` and `email`, and a client secret. Set `ONEDRIVE_CLIENT_ID` and `ONEDRIVE_CLIENT_SECRET` per environment, and redeploy integrations-worker. Check a work account as well as a personal one: Graph documents the change list only for a drive's root, so whether it works on the app folder of a work account, and whether quota can be read with app-folder permission alone, is not verified.
- **PXH-7: a real Nextcloud, Synology and Koofr.** Add each on the Storage page with an app password, and press Check. No secret or redirect URI has to be set up.

## Departures from the design
- The contract keeps PX3's names `put`, `get` and `head` for the design's `write`, `read(range)` and `stat`; `checksum` is a field of what they return, not a call.
- A file has a `path` (what the provider needs to reach it, opaque) and a `name` (where it sits under the root), because Drive has no paths.
- PXH-2 and PXH-3 shipped in one pull request: CI redeploys a Worker only when the Worker's own directory changes, so a package-only PXH-2 would have deployed nothing.
- Drive's broad access is `drive.readonly` beside `drive.file`, not the full `drive` scope: PixelRoll never needs to change a file it did not write.
- The credentials table was replaced, not altered: its CHECK named two providers, and SQLite cannot change one in place. The old table is left, unread.
- Files sit flat in the PixelRoll folder in Drive; the key is in each file's `appProperties`. Two uploads at once would otherwise create the same folder twice, which Drive allows.
- Dropbox needs two registered apps for its two access levels, because Dropbox fixes how much an app sees when it is registered.
- A renamed folder in OneDrive does not rename its files in the change list (Graph reports only the folder), so their names in the file index are right again after the next full listing. Files are known by id, so nothing is lost meanwhile.
- WebDAV has no change list, so its file index is refreshed by full listings.
