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

## 3. The side door
A **camera folder** (`cam_…`) is a folder on a connection that a phone's cloud app fills, with the library its videos go to. Every ten minutes the file index is asked for files over 95 MB in it that nothing was done with yet. Each is fetched by an UploadSession with a `source`: it reads the file in parts from one connection, writes it to another, and proves it as it proves any upload. The photo is recorded as for a person's upload, so the same video is one photo however it came, and the Immich app is told that it is there. The file in the folder is only read.

`GET`, `POST /photos/camera-folders` and `DELETE /photos/camera-folders/{cam}`, for owners and admins, because the names in someone's cloud are theirs to see. A folder stops when the person who set it up may no longer do so.

A 413 says this in words, and the Immich surface adds `x-pixelroll-upload-hint: camera-folders`.

## 4. Videos too large to process
Media Transformations takes under 100 MB. A larger video keeps an icon and plays from its original, and a job (`photos_media_job`) waits. An agent asks for work, so nothing reaches into a home. Between Workers, under `/v1/internal/tenants/{ten}`:

| Route | |
|---|---|
| `POST /media-jobs:claim` `{max?}` | up to ten jobs, each with a lease of 15 minutes |
| `POST /media-jobs/{ast}:extend` `{lease}` | still at it |
| `GET /media-jobs/{ast}/original?lease=` | the video, whole or by range |
| `PUT /media-jobs/{ast}/still?lease=` | a frame (JPEG, PNG, WebP, up to 20 MB); PixelRoll makes the thumbnail and preview from it |
| `PUT /media-jobs/{ast}/playback?lease=` | H.264 in an MP4, up to 95 MB, whole and not in fragments. Everything in it that playing does not need is blanked, so it says nothing of where it was taken |
| `POST /media-jobs/{ast}:complete` `{lease}` | done; needs a still |
| `POST /media-jobs/{ast}:fail` `{lease, reason, final?}` | tried up to five times unless `final` |

Whoever serves the agents (home-agent epic) checks which tenant an agent belongs to and calls these. What an agent sends is opened and checked, not believed.

## 5. Copies of large files
The transfer queue copies files up to 2 GB in one alarm. A larger one goes through an UploadSession with a `source`, and the queue looks in until it is there. So backups, repairs and moves (placement epic) work for files of any size the destination takes.

While a copy is under way the session owns it, and giving up deletes it. Once it is proven and recorded, the session lets go, and only then does a move remove the source. The name at the destination is a person's choice, so somebody else can put a file there meanwhile: that ends the copy with `name_taken`, and their file is neither written over nor deleted.

## 6. The console
Upload progress with resume, and camera folders, in the photos web app (console epic, on `packages/upload-client` and `sdk.photoUploads`). The help page for the side door is `docs/large-videos.md`.

## 7. Events, secrets, and integrations
Presigned URLs and Graph `uploadUrl`s are minted per request and short-lived; Drive resumable session URIs are checked to work without a token on the Drive API itself (the research found this only for Cloud Storage and Photos docs).

## 8. Out of scope
Raising Cloudflare plan limits; a fork of the official app (the immich-server epic decides).
