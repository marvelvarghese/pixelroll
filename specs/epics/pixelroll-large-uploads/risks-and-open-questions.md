# pixelroll-large-uploads — risks and open questions

Each entry is a letter, a title, and a state: **RISK** (open, with a mitigation), **RESOLVED** (decided; say what and why), **ACCEPTED** (a cost we carry knowingly), **SETTLED** (decided for now; revisit on a stated cadence). Facts marked "not verified" come from the research's own caveats.

## PXU-A — Whether the official app chunks uploads (RISK)
Checked 2026-12-23: Immich v4.0.0 serves resumable uploads at `/api/uploads`, but neither its app nor its web page uses them yet. Until they do, the side door is the official-app answer.

## PXU-B — Immich PR status (RESOLVED)
PR #22385 (the IETF draft, on the server only) was merged on 12 December 2026 and is in v4.0.0. PR #31685 (Immich's own chunked API) was closed without merging on 20 September 2026, in favour of the draft. PixelRoll follows the pinned release's `/api/uploads`; there is no second API to adopt.

## PXU-C — Drive resumable session URIs without a token (RISK)
Drive's documentation says neither that a session's address works without a token nor how it answers a web page; only Cloud Storage's does. The client is given the address, and when the storage does not take two tries it goes on through PixelRoll, so a wrong guess costs speed and not the upload. A real account settles it (owner). OneDrive documents that its address takes no token, and says nothing about web pages.

## PXU-D — Bytes that go straight to the storage are not paced (ACCEPTED)
The connection's governor sees only PixelRoll's own calls. A client sends at most four parts at once, and a provider that answers 429 makes it wait.

## PXU-E — A bucket must let the web page in (ACCEPTED)
A bucket needs a CORS rule for the console's origin with `PUT`. Without it uploads work, through PixelRoll and slower. The runbook of `upload-client` says which rule.

## PXU-F — Reading back costs time and requests (ACCEPTED)
A 2 GB file straight to a bucket is read once more by PixelRoll before it counts. The alternative is to believe the client or a checksum of parts, which would make a damaged file a photo.

## PXU-G — What a cloud's camera upload does to a video (RISK)
Not verified: OneDrive, Dropbox or Nextcloud may convert or strip a video. It is still backed up, but its checksum is then another, and the Immich app goes on trying to send the original. A real phone settles it (owner).

## PXU-H — The Immich app keeps trying a video it cannot send (ACCEPTED)
Until its bytes come in by the side door, the app shows the video as not backed up. Nothing on the server can change that.
