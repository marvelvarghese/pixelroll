# pixelroll-large-uploads — risks and open questions

Each entry is a letter, a title, and a state: **RISK** (open, with a mitigation), **RESOLVED** (decided; say what and why), **ACCEPTED** (a cost we carry knowingly), **SETTLED** (decided for now; revisit on a stated cadence). Facts marked "not verified" come from the research's own caveats.

## PXU-A — Whether the official app chunks uploads (RISK)
Not verified; PX1 checks. Until upstream lands, the side door is the official-app answer.

## PXU-B — Immich PR status (RISK)
Neither PR's merge status was checked; track both and keep our endpoints compatible with whichever lands.

## PXU-C — Drive resumable session URIs without a token (RISK)
Shown in Cloud Storage and Photos docs, not checked on the Drive page; fall back to chunked-through-Worker for Drive if not.
