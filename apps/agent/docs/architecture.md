# agent: architecture

- `main.go`, `cmd_*.go`: the command line, a file for each command.
- `internal/config`: `config.json` (what the user set up) and `identity.json` (the token). Both are readable by their owner only, and nothing the server sends can change them.
- `internal/channel`: the connection to PixelRoll. The messages are in `packages/contracts/src/agents.ts`.
- `internal/update`: installs a newer release that is signed with the key built into the binary.
- `internal/version`: set by the release build.
- `scripts/go.mjs`: runs Go for turbo. `scripts/release.mjs`: builds a release.

## The channel

One WebSocket, opened by the agent to `GET /v1/agents/channel`. The agent says hello (its version, and the names of what it offers), then "ping" every 25 seconds; when no "pong" comes back within 20 it drops the connection and opens another, waiting from half a second to five minutes, at random, longer each time. All work belongs to the connection it came over and ends with it. PixelRoll closes with 4001 (the same agent connected again elsewhere), 4002 (it does not understand this version) or 4003 (revoked); the agent then stops.

Bytes never go over the WebSocket, which has no way to say "slower". For each piece of work with bytes the agent makes a request of its own, `GET` or `PUT /v1/agents/streams/{work id}`, and the ordinary flow control of HTTP does the rest.

An error that goes to PixelRoll is a code and words that name nothing on the machine. The details stay in the agent's log, which never holds the token.

## What the agent does not trust

The server is not trusted with the machine. It can only ask for the few things the agent knows (there is no "run this"), in the folders, at the one machine-learning address and with the ffmpeg jobs that the user switched on here. A folder is named by the name its user gave it; its real path is never sent.
