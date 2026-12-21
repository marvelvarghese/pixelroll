# pixelroll-home-agent — risks and open questions

Each entry is a letter, a title, and a state: **RISK** (open, with a mitigation), **RESOLVED** (decided; say what and why), **ACCEPTED** (a cost we carry knowingly), **SETTLED** (decided for now; revisit on a stated cadence). Facts marked "not verified" come from the research's own caveats.

## PXG-A — Home connections are slow and intermittent (ACCEPTED)
Agent connections are tier cold by default; jobs wait with a visible state when the agent is offline.

## PXG-B — Supply-chain trust in the agent binary (RISK, mitigated)
Reproducible builds, signed releases, checksums published; source in the AGPL repo.
