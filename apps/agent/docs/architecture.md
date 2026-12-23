# agent: architecture

- `main.go`, `cmd_*.go`: the command line, a file for each command.
- `internal/config`: `config.json` (what the user set up) and `identity.json` (the token). Both are readable by their owner only, and nothing the server sends can change them.
- `internal/channel`: the connection to PixelRoll. The messages are in `packages/contracts/src/agents.ts`.
- `internal/folder`: the user's folders. `local.go`, `smb.go` and `sftp.go` are the three kinds; `folder.go` is what is the same for all, `ops.go` what PixelRoll can ask for, `sums.go` the checksums that are known.
- `internal/mlproxy`: passes questions to the one machine-learning server the user set, at `/predict` and nowhere else. No redirect is followed, and a failure is passed on as its number only.
- `internal/transcode`: videos. `jobs.go` takes a job from PixelRoll and hands in what it made; `ffmpeg.go` has every argument ffmpeg is ever given; `limit_linux.go` its limits.
- `internal/update`: installs a newer release that is signed with the key built into the binary.
- `internal/version`: set by the release build.
- `scripts/go.mjs`: runs Go for turbo. `scripts/release.mjs`: builds a release.

## The channel

One WebSocket, opened by the agent to `GET /v1/agents/channel`. The agent says hello (its version, and the names of what it offers), then "ping" every 25 seconds; when no "pong" comes back within 20 it drops the connection and opens another, waiting from half a second to five minutes, at random, longer each time. All work belongs to the connection it came over and ends with it. PixelRoll closes with 4001 (the same agent connected again elsewhere), 4002 (it does not understand this version) or 4003 (revoked); the agent then stops.

Bytes never go over the WebSocket, which has no way to say "slower". For each piece of work with bytes the agent makes a request of its own, `GET` or `PUT /v1/agents/streams/{work id}`, and the ordinary flow control of HTTP does the rest.

An error that goes to PixelRoll is a code and words that name nothing on the machine. The details stay in the agent's log, which never holds the token.

## Files

- **Whole or not at all.** A file is written as `.<random>.pxr-part` in the folder it will be in, compared with its checksum, and renamed. A large one arrives in pieces of 8 MiB, each with its checksum, and goes on after an interruption from what is there. What a killed agent leaves is a hidden part, taken away once it is eight days old. SMB, and SFTP servers without OpenSSH's rename, cannot rename over a file: the old one steps aside as `<name>.pxr-old` for that moment.
- **Inside the folder.** On this machine the operating system keeps every access below the folder (Go's `os.Root`). On a share or a server each part of a name is looked at for links first, since servers follow them by themselves; what a Samba server resolves without showing it is that server's own setting ("wide links" is off unless somebody turned it on).
- **An unplugged disk is not an empty one.** A folder that PixelRoll may write to holds `.pixelroll-folder`. While that file is not there, everything is answered with "unavailable", never "not found": otherwise PixelRoll would think that all copies were lost, and write new ones into the empty mount point.
- **Checksums** are SHA-256, worked out by the agent. They are kept with the file's size and time in `checksums.jsonl`, for thirty days; then a file is read again when it is asked about, which is how a disk that loses bits is found.
- **Not shown:** what NAS systems keep beside files (`@eaDir`, `#recycle` and the like), links, and names that PixelRoll could not ask for.

## Videos

While videos are switched on, the agent asks for one every three minutes, and at once after it finished one (`/v1/agents/media-jobs…`, photos-worker's `media-jobs.ts`). It has the job on a lease that it renews every five minutes; when it is killed or revoked the lease runs out and the job goes to another. The original is fetched in ranges of 32 MiB and compared with its checksum.

ffmpeg is started directly with fixed arguments and an empty environment. The kind of file is given from PixelRoll's type, from a list without playlists, and only the `file` protocol is allowed, so a "video" cannot have it read other files or addresses. It is stopped after its time. On Linux it also has a limit on memory and on what it writes, runs after everything else, and ends with the agent. The copy is H.264 and AAC, at most 1280 pixels and 2.5 Mbit/s, less when it would not fit in 95 MB; under 120 kbit/s none is made and the video plays from its original. HDR is turned into ordinary colours when this ffmpeg has `zscale`.

## What the agent does not trust

The server is not trusted with the machine. It can only ask for the few things the agent knows (there is no "run this"), in the folders, at the one machine-learning address and with the ffmpeg jobs that the user switched on here. A folder is named by the name its user gave it; its real path is never sent.

## Which folder is which

`folder add` puts `.pixelroll-folder` in a folder PixelRoll may write to, with an id in it, and keeps the id in `config.json`. Before a write, and before a file is called missing, the agent looks at it: without it the disk is not there, and with another id it is another disk. A folder that has one keeps it, so the same folder has the same id through another machine or protocol, and PixelRoll refuses to count it as a second place. Ids of folders above it are looked for once, when it is added.

A change of names (rename, remove) that was called off before it began never begins. One that has begun is seen through, up to two minutes, before another change in that folder may start: a late one could undo a newer write.
