# agent: architecture

- `main.go`, `cmd_*.go`: the command line, a file for each command.
- `internal/config`: `config.json` (what the user set up) and `identity.json` (the token). Both are readable by their owner only, and nothing the server sends can change them.
- `internal/update`: installs a newer release that is signed with the key built into the binary.
- `internal/version`: set by the release build.
- `scripts/go.mjs`: runs Go for turbo. `scripts/release.mjs`: builds a release.

## What the agent does not trust

The server is not trusted with the machine. It can only ask for the few things the agent knows (there is no "run this"), in the folders, at the one machine-learning address and with the ffmpeg jobs that the user switched on here. A folder is named by the name its user gave it; its real path is never sent.
