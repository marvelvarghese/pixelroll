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
