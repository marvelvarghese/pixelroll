# pixelroll-storage-hub — risks and open questions

Each entry is a letter, a title, and a state: **RISK** (open, with a mitigation), **RESOLVED** (decided; say what and why), **ACCEPTED** (a cost we carry knowingly), **SETTLED** (decided for now; revisit on a stated cadence). Facts marked "not verified" come from the research's own caveats.

## PXH-A — Provider app reviews (Google restricted scopes, Dropbox production, Microsoft publisher) (RISK, mitigated)
Default to narrow scopes (`drive.file`, Dropbox app folder); document bring-your-own OAuth client for self-hosters; start reviews early. Review rules not verified.

## PXH-B — S3 ETag is not a content hash for multipart uploads (RESOLVED)
Store our own SHA-256 as object metadata (`x-amz-meta-sha256`) at write time and compare that; ETag only for single-part objects.

## PXH-C — Provider rate limits differ and change (RISK, mitigated)
Rate limits are learned by AIMD per connection, not hard-coded; the manifest's `rate_limit_hint` is only a starting value.

## PXH-D — WebDAV servers vary widely (ACCEPTED)
Support the common subset (PROPFIND, GET range, PUT, DELETE, MOVE); servers without checksums get a stored SHA-256 and periodic sampled reads.
