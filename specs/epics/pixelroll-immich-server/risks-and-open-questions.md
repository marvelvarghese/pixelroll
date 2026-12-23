# pixelroll-immich-server: risks and open questions

Each entry is a letter, a title, and a state: **RISK** (open, with a mitigation), **RESOLVED** (decided; say what and why), **ACCEPTED** (a cost we carry knowingly), **SETTLED** (decided for now; revisit on a stated cadence). Facts marked "not verified" come from the research's own caveats.

## PXK-A: Immich majors land faster than we can port (RISK, mitigated)
Pin, gate and rehearse. Stay one major behind if needed, and say so in the app message. Because the gateway is separate from the core, an Immich major changes only the gateway's mappings, never the core API.

## PXK-B: Fork the app or not (REPLACED on 2026-12-23)
The answer was: use the official app, no fork. The owner decided on 2026-12-23 that PixelRoll gets an app of its own, for the Play Store first; whether it starts from Immich's is open. See [`pixelroll-mobile-app`](../pixelroll-mobile-app/) (PXN). The official app goes on working with PixelRoll.

## PXK-C: Immich concepts with no native equivalent (RISK, mitigated)
Some Immich features may not map cleanly onto PixelRoll's native model (for example Immich's own "libraries" for external folders, or per-user storage labels). **Mitigation:** PX1 lists every endpoint the pinned app calls. A concept the core lacks is either added to the native API, if PixelRoll's own app needs it too, or emulated in the gateway with its state in the gateway's own tables. The gateway never reaches into core tables.

## PXK-D: Several servers over one library (RESOLVED)
Two virtual servers may expose the same library. **Decision:** allowed. Both read and write the same core assets, and sync checkpoints are kept per server, so each app stays consistent.

## PXK-E: Immich ids are UUIDs (RISK)
The pinned app may validate ids as UUIDs (not verified; PX1 checks). **Mitigation:** a reversible encoding from native prefixed ULIDs to UUIDs inside the gateway.
