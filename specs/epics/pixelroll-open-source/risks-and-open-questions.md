# pixelroll-open-source — risks and open questions

Each entry is a letter, a title, and a state: **RISK** (open, with a mitigation), **RESOLVED** (decided; say what and why), **ACCEPTED** (a cost we carry knowingly), **SETTLED** (decided for now; revisit on a stated cadence). Facts marked "not verified" come from the research's own caveats.

## PXO-A — Licence and trademark review (RISK)
Not legal advice; have the notices and descriptive use of 'Immich' reviewed before the repository is public. A review by an agent is in [licence-review.md](licence-review.md); a lawyer's is still owed.

## PXO-B — Ported code drifts from upstream (ACCEPTED)
Headers pin the upstream commit; the immich-server upgrade playbook (PXK5) re-diffs ported modules each major.
