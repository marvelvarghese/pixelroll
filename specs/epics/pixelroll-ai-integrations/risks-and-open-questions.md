# pixelroll-ai-integrations — risks and open questions

Each entry is a letter, a title, and a state: **RISK** (open, with a mitigation), **RESOLVED** (decided; say what and why), **ACCEPTED** (a cost we carry knowingly), **SETTLED** (decided for now; revisit on a stated cadence). Facts marked "not verified" come from the research's own caveats.

## PXI-A — No face model on Workers AI (ACCEPTED)
Faces need an Immich ML server or GPU endpoint; documented in the grand epic (PX-D).

## PXI-B — EmbeddingGemma 2 vs CLIP quality for photos (RISK)
Not verified; measure on a labelled test set in the smart search milestone before recommending a default.

## PXI-C — Immich ML server has no auth of its own (RESOLVED)
Every integration puts auth in front: Access service token, reverse-proxy auth, or the home agent.

## PXI-D — Vectorize index count per account (RISK)
See grand epic PX-C; keep a small allow-list of models per instance.
