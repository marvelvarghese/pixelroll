# pixelroll-immich-server (PXK): implementation status

As-built ≠ intent. This file records what actually shipped, and every place the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| PXK0: the spec | ✅ Shipped 2026-12-21, with the grand epic's PX0 | [#3](https://github.com/marvelvarghese/pixelroll/pull/3) |
| PXK1: virtual servers at full breadth | ⏳ Built; not deployed yet | this PR |
| PXK2: the Immich surface over the core | | |
| PXK3: sync and multi-device | | |
| PXK4: conformance, flags and version gate | | |
| PXK5: major upgrade playbook | | |

## PXK1 as built
- **Several servers.** A workspace has up to 20. Its owners and admins make and change them; anyone else sees only the servers they may sign in to, and is told there is no other.
- **Libraries.** A manager puts on a server only libraries they are in. The gateway names the server's libraries on every call to the native API (`x-photos-libraries`), and photos-worker leaves everything else out: timelines, albums and their counts, comments, search, the map, the trash, the feed and files. So the scope is one rule in `packages/photos-db`, not a filter in each handler.
- **People.** A server is for everyone in the workspace, or for chosen people. This, and being in the workspace, is asked at sign-in and again on every request. Someone taken off a server loses their devices, app passwords and API keys there. If membership does not answer, the app gets 503, not 401, which would sign it out.
- **Someone who leaves the workspace** is refused at their next request. When membership-worker says so (`POST /v1/internal/organizations/{org}/members/{usr}:ended`), their devices, app passwords, keys and places on servers go too, so that a new invitation brings none of it back. membership-worker's call is the console epic's (PXC-12).
- **Pause, resume, delete, sign out** take effect at the next request, and are in the audit log (`immich.server.*`, `immich.session.*`, `immich.api_key.*`).
- **API keys** for each server, with Immich's permissions, through Immich's own `/api-keys` and the platform API. What each operation needs comes from the pinned spec (`packages/contracts/src/immich-operations.ts`) and is asked in one place.
- **Custom domains** through Cloudflare for SaaS, and `<slug>.<domain>` once servers have a domain. Both are off until configured.
- **The console:** Immich servers, a list and a page for each.
- **Schema:** `photos_control_060` to `062`.

## Departures from the design
- **Everyone or chosen people.** The design has a list of members only. Servers from PX4 let everyone in, and go on doing so.
- **Someone in none of a server's libraries gets their own put on it**, for themselves alone, when they make an app password or sign in. Otherwise they could sign in and have nowhere to back up to.
- **Changing servers is an owner's or admin's**, as designed; PX4 let any member do it.
- **`server_paused`** is answered where the platform API is asked to sign someone in to a paused server; the app gets 503.
- **Errors on the Immich surface are `{ message }`**, as the pinned release answers. PX4 answered an older shape.
- **An API key's `updatedAt`** is when it was made.

## Open and unverified
- **The owner's:** the app on a phone against two servers; Cloudflare for SaaS (a zone with nothing else on it, a token, the CNAME target; see `docs/self-host/`) and a first real domain. The code was tested against a fake made from Cloudflare's documentation.
- **For the console (PXC):** people who have not signed in to a server are listed by their id. The workspace's member list has no names or addresses to show.
- On stage the check has one person and no photos, so "over different libraries" is proven by the tests, with the real workers on SQLite.
