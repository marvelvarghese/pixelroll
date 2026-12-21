# pixelroll-console — risks and open questions

Each entry is a letter, a title, and a state: **RISK** (open, with a mitigation), **RESOLVED** (decided; say what and why), **ACCEPTED** (a cost we carry knowingly), **SETTLED** (decided for now; revisit on a stated cadence). Facts marked "not verified" come from the research's own caveats.

## PXC-A — Policy editor too complex for non-experts (RISK, mitigated)
Presets (one copy, two providers, 3-2-1) on top of the rule form; dry-run preview before save.

## PXC-B — Photos web app duplicates the Immich web app (ACCEPTED)
We cannot ship Immich's web app under our name without attribution work; ours runs on the native API and focuses on copy state, which Immich's cannot show. People who want Immich's app still get it through a virtual Immich server.
