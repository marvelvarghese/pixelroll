# pixelroll-placement — risks and open questions

Each entry is a letter, a title, and a state: **RISK** (open, with a mitigation), **RESOLVED** (decided; say what and why), **ACCEPTED** (a cost we carry knowingly), **SETTLED** (decided for now; revisit on a stated cadence). Facts marked "not verified" come from the research's own caveats.

## PXP-A — Quota readings lag behind writes (RESOLVED)
PoolLedger reserves bytes atomically and treats provider quota as an upper bound refreshed on a schedule; reservations expire if a write never commits.

## PXP-B — Two accounts at one provider are one failure domain for outages (RESOLVED)
`spread: provider` is the default for originals; account-level spread is allowed but labelled weaker.

## PXP-C — Erasure-coded and encrypted files are unreadable in provider apps (ACCEPTED)
Both are opt-in, labelled in the policy editor, and suggested for cold archives only.

## PXP-D — Losing the encryption key loses the library (RISK, mitigated)
Recovery kit (printed key) at enable time, and a confirm step; the server never holds the key in clear.

## PXP-E — Scrub cost on providers with tight API quotas (RISK, mitigated)
Scrub uses metadata calls only for the weekly pass, runs at the lowest transfer priority, and respects the connection's token bucket.

## Future scope: distributed storage
These apply only if distributed storage (design §6) is picked up. They are kept so the next planner starts from them.

### PXP-F — People mistake extra copies for backups (RISK, mitigated)
Extra copies can vanish whenever space is needed. **Mitigation:** they never count as copies in health or badges, the switch is labelled beta with a plain warning, and backups are a separate, explicit role.

### PXP-G — Filling every connection costs API calls and egress (RISK)
Copying every asset to every connection multiplies uploads and provider API calls, and may cost egress where the source is an S3 bucket. Not measured. **Mitigation:** the filler runs at the lowest transfer priority inside each connection's token bucket, and a research spike measures cost before any code.

### PXP-H — Deletes may not free space at once (RISK)
Google Drive keeps trashed files in quota until they are permanently deleted, and its storage figures can take up to 48–72 hours to update. Dropbox and OneDrive behaviour is not verified. **Mitigation:** permanent delete for evictions, PoolLedger's own ledger as the source of truth, and a research spike checks each provider.

### PXP-I — Provider terms on filling free tiers (RISK)
Filling every free tier with extra copies may conflict with some providers' terms (grand risk PX-M). Not checked. **Mitigation:** the owner opts in per library; a research spike reads each provider's terms.

