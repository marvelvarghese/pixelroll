# Security policy

PixelRoll holds the index of people's photo libraries and the credentials
for the storage those photos live in, so we take reports seriously and
thank you for making one.

## Reporting a vulnerability

**Please do not open a public issue, discussion or pull request for a
security problem.** Report it privately instead, through this repository's
[private reporting form](https://github.com/marvelvarghese/pixelroll/security/advisories/new)
(the Security tab → "Report a vulnerability"). Only the maintainers can
read it, and we can work on a fix with you there.

If the form is not available to you, open an issue that says only that you
have a security report and asks for a private contact, with no details.

Please include what you can of:

- the component (`apps/api-edge`, a Worker, the console, the Immich-compatible
  gateway) and the commit or the deployment you found it on;
- how to reproduce it, and what an attacker gains (another tenant's data,
  a stored credential, a session, …);
- whether you have shared it with anyone else.

## What happens next

- We aim to acknowledge a report within **3 working days**, and tell you within
  **10 working days** whether we accept it and what we plan.
- We fix accepted reports on `main`; a merge deploys to the hosted
  instance, so a fix is live once its run is green. Self-hosted instances
  take the fix by merging from this repository.
- We publish a GitHub security advisory once a fix is deployed, crediting
  you unless you ask us not to.

## Scope

In scope: this repository's code and the instance it deploys (the
`*.workers.dev` hosts named in `intent.yaml`). Especially welcome: anything
that crosses a tenant boundary, reads or decrypts a stored storage
credential, bypasses sign-in or an app password on a virtual Immich
server, or reaches a Worker other than `api-edge` and the Immich gateway
from the internet.

Out of scope: denial of service by volume, findings that need a compromised
Cloudflare or GitHub account, missing headers without a demonstrated
impact, and vulnerabilities in Immich itself (report those to the
[Immich project](https://github.com/immich-app/immich/security)) or in a
third-party dependency without a PixelRoll-specific impact (report those
upstream; tell us if PixelRoll is exposed).

## Supported versions

Only `main`, as deployed. There are no release branches.

## Testing

Test only against an instance you run yourself (see the
[self-host guide](docs/self-host/)) or against accounts you own. Do not
access, change or delete other people's data, and stop and report as soon
as you find you could.
