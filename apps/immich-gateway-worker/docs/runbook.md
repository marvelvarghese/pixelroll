# immich-gateway-worker: runbook

`GET /v1/organizations/{org}/immich-servers` through api-edge lists a workspace's servers. A paused server answers the app with 503. Deleting a server removes its sessions, keys, members, library links and name; photos are untouched.

"This Immich app is version N…": the app has updated past, or is older than, the release this server speaks for. It is not signed out and its backups go on; everything else is refused. To move to a new major, follow the upgrade playbook in `specs/epics/pixelroll-immich-server/upgrade-playbook.md`.
