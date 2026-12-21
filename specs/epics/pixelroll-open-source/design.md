# pixelroll-open-source — design

Refines the grand design (`../pixelroll-photos-hub/design.md`). Worker and package names are confirmed against the bootstrapped repository when the first task of this epic starts.

## 1. The resource
`NOTICE` (upstream projects, licences, ported paths), a header convention `// Ported from immich-app/immich <path> @ <commit> (AGPL-3.0)`, `docs/self-host/`.

## 2. The API
The server exposes a 'source' link (AGPL network-use clause) in `/api/server/about` and the web footer.

## 3. The console
Footer link to source and licence.

## 4. Events, secrets, and integrations
Self-host guide uses the user's own Cloudflare account (Workers Paid), D1, KV, Vectorize, Queues, Workflows; bring-your-own OAuth clients for Google, Dropbox and Microsoft.

## 5. Out of scope
Legal review itself (named as a dependency); hosted service terms.
