# pixelroll-large-uploads — design

Refines the grand design (`../pixelroll-photos-hub/design.md`). Worker and package names are confirmed against the bootstrapped repository when the first task of this epic starts.

## 1. The resource
`upload_session` in the UploadSession DO (id `ups_…`: asset_id, connection_id, mode direct|chunked|rufh, provider_session_ref, offset, parts, sha1_expected, expires_at). On commit, an `asset` and its first `replica` are written and placement queues the rest.

## 2. The API
`POST /v1/organizations/{org}/storage/uploads` → `{mode, urls|uploadUrl|session}`; `PUT …/uploads/{ups}/chunks/{n}`; `POST …/uploads/{ups}:complete`. On each virtual Immich server's hostname (gateway, PXK): RUFH endpoints (`POST /api/upload` with `Upload-Draft-Interop-Version`, `HEAD`/`PATCH` for offset and append) as in Immich PR #22385, plus PR #31685's chunked API if it lands. A 413 for an oversized body includes the side-door hint.

## 3. The console
Upload progress with resume in the photos web app; a help page for the side door (turn on OneDrive/Dropbox/Nextcloud camera upload for videos).

## 4. Events, secrets, and integrations
Presigned URLs and Graph `uploadUrl`s are minted per request and short-lived; Drive resumable session URIs are checked to work without a token on the Drive API itself (the research found this only for Cloud Storage and Photos docs). Side-door matching: the file index notices a new file in a connected camera-upload folder and matches it by checksum to a failed app upload.

## 5. Out of scope
Raising Cloudflare plan limits; a fork of the official app (the immich-server epic decides).
