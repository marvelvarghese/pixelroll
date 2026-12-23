# integrations-worker — architecture

A `cloudflare-worker-turbo` component: TypeScript built by the turbo pipeline
from `apps/integrations-worker`, deployed per environment by its CI lane.

## Bindings and wiring

- **Service bindings** → `membership-worker`, `policy-worker`, `billing-worker`, `projects-worker` —
  in-process RPC to sibling Workers; no public hops between contexts.
- **Wired configuration** (resolved at deploy time from job-output
  secrets published by the infrastructure terraform; names only):
  `WIRING_CLOUDFLARE_D1_STAGE`, `WIRING_CLOUDFLARE_D1_PROD`.

## Boundaries

This Worker owns its bounded context: its data, its invariants, its
API surface (exposed to the fleet through the edge). Cross-context calls
go over service bindings; nothing else may reach into its storage.

## Storage credentials

`storage-custody.ts` keeps the credentials of storage connections in `integrations_storage_grants`, encrypted with `STORAGE_CREDENTIALS_KEY`, and mints a usable one per call for storage-hub-worker. OAuth providers are entries in `storage-oauth-providers.ts`; adding one also means naming it in api-edge's `STORAGE_OAUTH_PROVIDERS`, which lets its callback through. `POST /v1/internal/storage-oauth/available` says which providers, and which of their access levels, can be signed in to on this environment, without saying what is missing; storage-hub-worker and photos-worker pass it on as `available`.

`src/ai-custody.ts` keeps the keys of AI models a workspace connected (`integrations_ai_grants`), encrypted with the storage custody key, for photos-worker only: internal routes under `/v1/internal/ai-credentials`. The keys of servers that photos are imported from are kept the same way, apart (`integrations_import_grants`, `/v1/internal/import-credentials`), and erased when the import is over. A sign-in to choose from Google Photos uses the storage OAuth flow (`google-photos` in `storage-oauth-providers.ts`), with a client of its own and for the person who signed in only.
