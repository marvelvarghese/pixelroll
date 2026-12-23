# agent

The home agent: a program that somebody runs on a computer or NAS at home, so that PixelRoll can use what is there without an open port. It opens every connection itself and listens on nothing.

- Folders on the machine, on an SMB share or behind SFTP become storage connections.
- A machine-learning server on the home network can be asked about photos.
- ffmpeg makes thumbnails and playable copies of videos too large for Cloudflare.

The guide for the people who run it is [docs/home-agent.md](../../../docs/home-agent.md).

## Depends on

- **api-edge**: pairing, the channel, and the bytes of files, at `/v1/agents…`.

## Depended on by

- **storage-hub-worker**: its `AgentSession` Durable Object is the other end of the channel.

Written in Go: one static file without a runtime, compiled for every system from any machine, with SMB, SFTP and WebSocket libraries under BSD and ISC licences, which AGPL-3.0 allows. See [third-party.md](third-party.md).
