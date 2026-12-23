# pixelroll-home-agent — risks and open questions

Each entry is a letter, a title, and a state: **RISK** (open, with a mitigation), **RESOLVED** (decided; say what and why), **ACCEPTED** (a cost we carry knowingly), **SETTLED** (decided for now; revisit on a stated cadence). Facts marked "not verified" come from the research's own caveats.

## PXG-A — Home connections are slow and intermittent (ACCEPTED)
Agent connections are tier cold by default; jobs wait with a visible state when the agent is offline.

## PXG-B — Supply-chain trust in the agent binary (RISK, mitigated)
Reproducible builds, signed releases, checksums published; source in the AGPL repo. The signing key is the owner's to make: until there is one, no build updates itself.

## PXG-C — A disk that is not there looks like an empty folder (RESOLVED)
An unplugged disk leaves an empty directory where it was mounted. The agent puts a small file, `.pixelroll-folder`, in each folder it may write to, and looks for it before it writes, before a finished file gets its name, and before it says that a file is missing. Without it, or with another disk's, the answer is "away", never "gone". In a read-only folder it puts nothing, so there an empty folder counts as away.

## PXG-D — The agent is run by a customer, so what it says is a stranger's word (RESOLVED)
Its answers are checked against what was asked: checksums, sizes, paths under the connection's own place. Bytes are cut off past the length that was asked for. A piece of work ends at its time limit even if the agent has begun to answer.
