# pixelroll-large-uploads — design

Refines the grand design (`../pixelroll-photos-hub/design.md`). Worker and package names are confirmed against the bootstrapped repository when the first task of this epic starts.

## 1. The resource
An upload (`ups_…`) is two things. A row, `photos_upload` in the control shard, says whose it is, which library it is for and what is known about the file; photos-worker owns it. An `UploadSession` Durable Object in storage-hub-worker holds the provider's handle on the upload, which is a secret, how far it is, and the space reserved for it. The object is the only thing that writes to the storage. When the file is proven, the asset and its first replica are written, and placement makes the other copies.

**Proof.** A file is stored when its size and SHA-1 are proven against what the provider holds. One of these does it: the provider's own checksum equals the one PixelRoll worked out from the bytes that passed through it; the provider reports a SHA-1 of the whole file (Drive); or PixelRoll reads the file back. S3, R2 and OneDrive uploads that went straight there are read back. The client's checksum is compared with the proven one and never taken for it.

**An end for everything.** An upload ends after six days, a day before R2 and Drive forget theirs. One that is given up, cancelled or expired leaves no parts, no file and no reserved space.

## 2. The API
Under `/v1/organizations/{org}/photos`:

| Route | What it does |
|---|---|
| `POST /libraries/{lib}/uploads` | what the file is: name, type, size, SHA-1 if known. Answers an upload, new or half done, or the photo that is that file |
| `GET /uploads`, `GET /uploads/{ups}` | mine that are not finished; how one stands, by what the storage says it holds |
| `POST /uploads/{ups}/links` | addresses to send bytes to the storage itself: one per part, or a session's |
| `PUT /uploads/{ups}/content?offset=` | bytes through PixelRoll, where the storage needs its credential |
| `POST /uploads/{ups}:complete` | every byte is there: check it and make the photo |
| `DELETE /uploads/{ups}` | give up |

On each virtual Immich server's hostname (gateway, PXK): the resumable-upload draft as Immich v4 serves it at `/api/uploads`. A 413 for an oversized body includes the side-door hint.

## 3. The console
Upload progress with resume in the photos web app; a help page for the side door (turn on OneDrive/Dropbox/Nextcloud camera upload for videos).

## 4. Events, secrets, and integrations
Presigned URLs and Graph `uploadUrl`s are minted per request and short-lived; Drive resumable session URIs are checked to work without a token on the Drive API itself (the research found this only for Cloud Storage and Photos docs). Side-door matching: the file index notices a new file in a connected camera-upload folder and matches it by checksum to a failed app upload.

## 5. Out of scope
Raising Cloudflare plan limits; a fork of the official app (the immich-server epic decides).
