# Run your own PixelRoll

This guide deploys your own PixelRoll on **one Cloudflare account**: the
API, the console, the photo library and its Immich-compatible servers. Your
photos stay in storage you connect (an S3-compatible bucket such as R2, or
Google Drive); PixelRoll keeps only the index.

PixelRoll is free software under the [GNU AGPL v3](../../LICENSE). If you
change it and let others use your instance, offer them your changed source
(step 3 sets the link every page shows).

> **Status.** Steps 1 and 3 were rehearsed on a checkout (2026-12-22):
> retargeted to a made-up workspace and subdomain, the intent validates, a
> full plan (48 components, 103 jobs) names only the new workspace and
> subdomain, every Worker config renders, and the typecheck, lint and test
> tasks pass. A run from a fresh Cloudflare account to a working instance
> (steps 2, 5 and 6) has **not** been recorded yet; the epic's status file
> (`specs/epics/pixelroll-open-source/IMPLEMENTATION-STATUS.md`) says when
> it is. If a step here is wrong, please open an issue.

## How it deploys

PixelRoll is an [Orun](https://github.com/sourceplane/orun) desired-state
repository: `intent.yaml` and each component's `component.yaml` declare
what runs where, and GitHub Actions (`.github/workflows/ci.yml`) plans and
applies it with the `orun` CLI. Pull requests verify; a merge to `main`
deploys to `stage` and then `prod`. The run authenticates to an **Orunbase
workspace** with GitHub's OIDC token, and the workspace mints short-lived
Cloudflare credentials from its Cloudflare connection, so no Cloudflare
token is stored in GitHub. Self-hosting means pointing a fork of this
repository at your own workspace and your own Cloudflare account.

Deploying Workers by hand with `wrangler` is possible in principle (each
`wrangler.template.jsonc` renders to a plain `wrangler.jsonc`), but the
ordering, the database migrations and the wiring between Workers are what
the pipeline does for you, and that path is not documented or tested.

## What you need

| | |
|---|---|
| Cloudflare | An account on the **Workers Paid** plan, which the design assumes (the photo pipeline runs Workflows and the Images binding; email goes through the Email Service), and its `workers.dev` subdomain (dashboard → Workers & Pages). |
| GitHub | An account to fork the repository into; Actions enabled on the fork. |
| Orunbase | A workspace (`ws_…`) with a **Cloudflare connection** to your account (it brokers a Workers-and-KV token and a separate D1 token per run) and your fork linked to it. Grant the connection Vectorize too if you want the search features when they land. |
| Tools | Node.js 20+, pnpm 10+, `gh`, and the `orun` CLI at the version `ci.yml` pins (`version:` under its setup step), signed in with `orun auth login`. |
| Optional | A domain on Cloudflare (otherwise everything runs on `workers.dev`); a Google Cloud project for Google Drive and Google sign-in; a GitHub OAuth app for GitHub sign-in; a Polar account for billing. |

## 1. Fork and retarget

Fork `marvelvarghese/pixelroll` and clone your fork. Then replace this
deployment's three identifiers with yours, in one commit:

1. **The workspace.** `git grep -l ws_1VR83ZKC` lists `intent.yaml` and
   every `component.yaml` that reads a secret; replace the id with yours
   everywhere. (In `intent.yaml` it is `execution.state.workspace`.)
2. **The `workers.dev` subdomain.** `git grep -l cookpool` lists the
   Worker configs, `intent.yaml`'s environment URLs, the console's
   `app-config.ts`, the API edge's `app-config.ts`, the console
   `component.yaml` (`workersDevSubdomain`) and the tests that assert those
   URLs. Replace `cookpool` with your subdomain.
3. **The repository.** In `intent.yaml`, `parameterDefaults.terraform`
   names `owner` and `repo` for each environment; set them to your fork.

The two `git grep` lists also include `.rebrand/values.json` (this
product's recorded inputs; in your fork they are yours, so let the
replacement stand), `ai/context/deployment.md` (regenerated from probed
state by the docs flow) and the epics' status files (history). A plain
replacement across every listed file is what the rehearsal below did:

```bash
git grep -l ws_1VR83ZKC | xargs sed -i.bak 's/ws_1VR83ZKC/<your ws_ id>/g'
git grep -l cookpool    | xargs sed -i.bak 's/cookpool/<your subdomain>/g'
find . -name '*.bak' -not -path './node_modules/*' -delete
```

Worker names keep the `pixelroll-` prefix; they are unique per account, so
they do not clash with this deployment. Leave `pixelroll.app` (the parked
domain placeholder) as it is unless you are setting a domain (see
"Your own domain" below).

Run the checks before you push:

```bash
pnpm install
pnpm typecheck && pnpm lint && pnpm test
orun validate --intent intent.yaml
orun plan --intent intent.yaml        # every component, per environment
```

## 2. Link the fork to your workspace

In Orunbase: create the workspace (or use one you have), add the
**Cloudflare connection** with an API token for your account, and link your
fork to the workspace, so CI's OIDC exchange from your fork's runs resolves
to it.
`orun cloud check --org <ws>` and `orun integrations list --org <ws>` say
whether the workspace is ready.

The pipeline publishes what it creates as workspace secrets that later
jobs read (`WIRING_CLOUDFLARE_D1`, `WIRING_CLOUDFLARE_KV`); you do not set
those. List what the workspace holds, by name only, with
`orun secrets list --org <ws> --env stage`.

## 3. Runtime secrets and settings

Set secrets per environment with
`orun secrets set <KEY> --org <ws> --env <stage|prod>` (the value is read
from your terminal; never commit one). Every one is optional for the first
deploy; the Worker that needs it says so when it is missing.

| Secret | Worker | What for |
|---|---|---|
| `SECRET_ENCRYPTION_KEY` | config, integrations, webhooks | Encrypts config secrets, webhook signing secrets and integration tokens: 64 hex characters (`openssl rand -hex 32`). |
| `OAUTH_STATE_SECRET` | identity | Signs the sign-in state for Google and GitHub sign-in. Random, 32+ bytes. |
| `INTEGRATIONS_STATE_SECRET` | integrations | Signs the state of connect flows (Google Drive). Random, 32+ bytes. |
| `GOOGLE_OAUTH_CLIENT_SECRET` | identity | "Sign in with Google" (its client id is a var, below). |
| `GITHUB_OAUTH_CLIENT_SECRET` | identity | "Sign in with GitHub". |
| `GOOGLE_DRIVE_CLIENT_ID`, `GOOGLE_DRIVE_CLIENT_SECRET` | integrations | Connecting Google Drive as photo storage. |
| `DROPBOX_CLIENT_ID`, `DROPBOX_CLIENT_SECRET` | integrations | Connecting Dropbox as photo storage: an app with App folder access. |
| `DROPBOX_FULL_CLIENT_ID`, `DROPBOX_FULL_CLIENT_SECRET` | integrations | Optional: a second Dropbox app with Full Dropbox access, for reading photos already there. |
| `ONEDRIVE_CLIENT_ID`, `ONEDRIVE_CLIENT_SECRET` | integrations | Connecting OneDrive (personal, work or school) as photo storage. |
| `BOX_CLIENT_ID`, `BOX_CLIENT_SECRET` | integrations | Connecting Box as photo storage. |
| `PCLOUD_CLIENT_ID`, `PCLOUD_CLIENT_SECRET` | integrations | Connecting pCloud as photo storage. |
| `GOOGLE_PHOTOS_CLIENT_ID`, `GOOGLE_PHOTOS_CLIENT_SECRET` | integrations | Importing photos chosen in Google Photos. |
| `IMMICH_HOSTNAMES_ZONE_ID`, `IMMICH_HOSTNAMES_TOKEN`, `IMMICH_HOSTNAMES_TARGET` | immich-gateway | Optional: people's own domains for their Immich servers, through [Cloudflare for SaaS](https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/start/advanced-settings/worker-as-origin/) on a zone of yours. The zone's id; a token with SSL and Certificates: Edit on that zone only; and the name in it that people point a CNAME at, which is the zone's fallback origin. Give immich-gateway-worker the route `*/*` on that zone, and use a zone with nothing else on it. |
| `POLAR_ACCESS_TOKEN`, `POLAR_WEBHOOK_SECRET` | billing | Paid plans through Polar; leave unset for a free instance. |
| `GITHUB_APP_*` | integrations | The GitHub App integration; not used by the photos product. |

Storage credentials (the keys of a connected bucket, Google Drive tokens) are encrypted with `STORAGE_CREDENTIALS_KEY`, which integrations-worker's deploy generates once per environment as a Worker secret. Do not set or delete it: without it, stored connections cannot be read and must be added again.

Non-secret settings are Worker `vars` in each `wrangler.template.jsonc`
(per environment):

- **`SOURCE_URL`** (api-edge, immich-gateway-worker) and
  **`CONSOLE_SOURCE_URL`** (the console, `apps/web-console-next/wrangler.jsonc`):
  your fork's URL. Unset, they name this repository; if you changed the code,
  set them so your users are offered your source (AGPL-3.0 section 13).
- `GOOGLE_OAUTH_CLIENT_ID`, `GITHUB_OAUTH_CLIENT_ID`,
  `OAUTH_REDIRECT_BASE_URL` and `OAUTH_ALLOWED_CONSOLE_ORIGINS`
  (identity-worker): your sign-in clients and URLs. The stage and prod
  client ids in the template are this deployment's; replace them with
  yours, or set them to `""` to turn that sign-in off.
- `OAUTH_APP_CLIENTS` (identity-worker): the apps that Google and GitHub may
  return to after signing in, as `name=address`, comma-separated. Unset, no
  app may. The address is the only one that app is ever returned to.
- `DEBUG_DELIVERY` (identity-worker): `"true"` returns the sign-in code in
  the API response instead of emailing it. Keep it `"true"` only until
  email works (below), and never on an instance others use.

## 4. Bring your own OAuth clients

Every provider client is yours: register it under your own account and
accept that provider's terms for your instance.

**Google (sign-in and Drive).** In Google Cloud, create a project, configure
the OAuth consent screen, and create a "Web application" client.

- Sign-in redirect URI:
  `https://pixelroll-api-edge-<env>.<subdomain>.workers.dev/v1/auth/oauth/google/callback`
- Drive redirect URI:
  `https://pixelroll-api-edge-<env>.<subdomain>.workers.dev/ingress/google-drive/callback`
- Drive uses the `drive.file` scope only (files PixelRoll created). It is
  not a restricted scope, so Google's security assessment does not apply to
  it. A consent screen in "Testing" serves up to 100 named test users;
  publishing it to everyone may need Google's brand verification (name,
  logo, privacy policy). Your use must follow the
  [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy).

**GitHub (sign-in).** Create an OAuth app; its callback URL is
`https://pixelroll-api-edge-<env>.<subdomain>.workers.dev/v1/auth/oauth/github/callback`.

**Dropbox, OneDrive, Box and pCloud.** Each needs an app of your own in the
provider's console, with the redirect URI
`https://pixelroll-api-edge-<env>.<subdomain>.workers.dev/ingress/<provider>/callback`
(`dropbox`, `onedrive`, `box` or `pcloud`) and its id and secret as workspace secrets
(the table above). What to choose in each console is in the storage hub's
`specs/epics/pixelroll-storage-hub/IMPLEMENTATION-STATUS.md`, under "Open for
the owner". Each provider's developer terms apply to your instance.

**S3-compatible storage (R2, B2, MinIO, AWS), Azure Blob and WebDAV.** No
client to register: a user adds the address and keys on the console's Storage
page, and
the keys are stored encrypted (`STORAGE_CREDENTIALS_KEY`).

## 5. Deploy

Push your retargeting commit to `main` of your fork (or open a pull request
and merge it). CI plans every component the first time and, in dependency
order: creates the D1 databases (the platform database and the photos
control and index shards) and the KV namespace, applies the migrations,
deploys the Workers, then the console. Watch it with `gh run watch`; a lane
that fails on a transient error can be retried with `gh run rerun --failed`.

A green run that planned no lanes deployed nothing: check the outcome, not
the colour.

## 6. Check it works

```bash
# the API answers, and names its source
curl -s https://pixelroll-api-edge-stage.<subdomain>.workers.dev/health
# → {"status":"ok", …, "source":"https://github.com/<you>/pixelroll", "license":"AGPL-3.0-only"}

# the console
open https://pixelroll-web-console-next-stage.<subdomain>.workers.dev
```

Then in the console: sign in (with `DEBUG_DELIVERY` on, the sign-in page
shows the code instead of emailing it), create your organization, open
**Storage** and add a connection, upload a photo on **Photos**, and open
**Immich app** to create a server. The server's address, an app password
and the Immich app (Settings → server address) back photos up to it; its
`<address>/api/server/about` names your source.

## Email

Sign-in codes and notifications go out through Cloudflare's Email Service
(`send_email` in notifications-worker). It needs a sending domain verified
in your account (DKIM and SPF) and `EMAIL_FROM_ADDRESS` on that domain;
until then mail does not deliver. Without a domain, keep `DEBUG_DELIVERY`
on for yourself only.

## Your own domain

Everything runs on `workers.dev` from the first deploy. To serve the console
and API on your domain, follow "Setting the domain later" in
[ai/context/operations.md](../../ai/context/operations.md): replace the
`pixelroll.app` placeholder, add the zone to your account, and enable the
parked `infra/terraform/cloudflare-domain` component. Virtual Immich servers
are path-based (`<gateway>/s/<slug>`) until the wildcard hostname lands.

## Keeping up

Pull from this repository into your fork and merge; each merge redeploys
what changed. Schema changes are numbered migrations applied on merge
(`packages/db/src/migrations/`); never edit one that has been applied. The
Immich compatibility is pinned to one app release
(`packages/contracts/immich/PINNED.md`).

## Names and trademarks

PixelRoll is not affiliated with or endorsed by the Immich project. Say
that your instance "works with the Immich app"; do not use "Immich" in your
instance's or product's name. If you rename PixelRoll, keep the NOTICE and
the licence.
