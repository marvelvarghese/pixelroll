# pixelroll-console — design

Refines the grand design (`../pixelroll-photos-hub/design.md`). Worker and package names are confirmed against the bootstrapped repository when the first task of this epic starts.

## 1. The resource
No new resources; reads connections, pools, policies, libraries, assets, replicas and integrations.

## 2. The API
Uses grand design §2.1 native photos routes and §2.2 platform routes. The photos web app never calls the Immich surface.

## 3. The console
Storage: Connections (list, add with the role question, detail with role change, re-auth, drain), Pools, Health, Transfers. Photos: Libraries (policy editor form with dry-run, members, AI opt-in, the distributed storage beta switch). Apps: the add-on list, with Immich servers (create, URL, QR, app steps, devices, pause and delete), built in the immich-server epic (PXK). Integrations: storage and AI manifests (baseline page extended). Photos web app: timeline with copy badges, asset viewer with copy list, albums, sharing, search, upload (direct/chunked via PXU).

## 4. Events, secrets, and integrations
Shows notifications from the baseline context; no secrets ever rendered (credential fields write-only).

## 5. Out of scope
A native mobile app; marketing site.
