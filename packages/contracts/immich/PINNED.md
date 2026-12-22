# Pinned Immich major

| | |
|---|---|
| App and server version | **v4.0.1** |
| Released | 2026-12-21 |
| Source | `immich-app/immich` at tag `v4.0.1` |
| OpenAPI | `open-api/immich-openapi-specs.json` at that tag (303 operations) |
| Pinned by | PX-6 (PX1 spike), 2026-12-22 |

Exactly one app major is supported at a time (immich-server epic, decision 4). Moving the pin follows the PXK5 upgrade playbook: diff the OpenAPI, regenerate types, update the mappings, run the e2e suite.
