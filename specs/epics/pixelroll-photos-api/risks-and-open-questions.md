# pixelroll-photos-api: risks and open questions

Each entry is a letter, a title, and a state: **RISK** (open, with a mitigation), **RESOLVED** (decided; say what and why), **ACCEPTED** (a cost we carry knowingly), **SETTLED** (decided for now; revisit on a stated cadence). Facts marked "not verified" come from the research's own caveats.

## PXA-A: Porting effort is larger than it looks (RISK, mitigated)
Build groups in the order the Immich app calls them (`USED-ENDPOINTS.md` from PX1), since that list is also a good map of what a photos app needs. Port Immich's logic where it helps, but keep our own shapes. Unbuilt groups answer `feature_off` rather than an error.

## PXA-B: HEIC and RAW coverage on Images (RISK)
Images lists HEIC with dimension limits, and RAW relies on embedded previews. Files that fail get a placeholder and are retried by the home agent if one is connected.

## PXA-C: Provider latency in the timeline (RISK, mitigated)
Thumbnails are cached at the edge and in the client. The spike (PX1) measures cold-cache scroll, and a hot-tier rule puts thumbnails on the fastest connection.

## PXA-D: The native API drifts from what the Immich gateway needs (RISK, mitigated)
If a native group lacks something an Immich endpoint needs, the gateway would be tempted to keep its own photo state. **Mitigation:** decision (4) in the README. Each PXA milestone's review checks the matching PXK mapping, and gaps are added here, not in the gateway.
