# immich-gateway-worker: runbook

`GET /v1/organizations/{org}/immich-servers` through api-edge lists a workspace's servers. A paused server answers the app with 503. Deleting a server removes its sessions, keys, members, library links and name; photos are untouched.
