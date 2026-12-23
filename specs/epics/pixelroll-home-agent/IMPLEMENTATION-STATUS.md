# pixelroll-home-agent (PXG) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| PXG0 — the spec | ✅ Shipped with PX0 | [#3](https://github.com/marvelvarghese/pixelroll/pull/3) |
| PXG1 — Agent and pairing | ✅ Shipped; a real agent paired on stage. The program itself is not published | [#74](https://github.com/marvelvarghese/pixelroll/pull/74) |
| PXG2 — Home storage | ✅ Shipped; an empty folder was storage on stage, without photos | [#74](https://github.com/marvelvarghese/pixelroll/pull/74) |
| PXG3 — ML proxy and transcode | ✅ Shipped; not tried on stage | [#74](https://github.com/marvelvarghese/pixelroll/pull/74) |

For people: [`docs/home-agent.md`](../../../docs/home-agent.md) says how to install, pair, run and remove the agent.

## As built
- **PXG-1, the program.** `apps/agent`, in Go: one static file, cross-compiled for seven systems, the same bytes from the same commit. It updates itself only to a newer version whose list of checksums is signed with the key built into it, never to an older one, and its user can switch that off. A build without a key, which is every build today, never updates. The release workflow starts by hand, for the repository's owner on `main`, and publishes nothing unless told to. CI builds and tests the agent only when it changed, on one system.
- **PXG-2, pairing and the channel.** `POST …/storage/agents:pair` gives a code that works once, for ten minutes; tries are limited to ten a minute by address. The token it is traded for is kept here as a hash, and on the machine in a file only its user can read. The agent opens one WebSocket to a Durable Object of its own, which sleeps while nothing happens. Bytes go in HTTPS requests that the agent makes, joined there to the request that waits for them, so a slow side slows the other down. Work has a time limit, a size limit and at most eight pieces at once. A machine that goes without a word is noticed within 75 seconds, and it comes back by itself, waiting between tries. Revoking ends the channel, the work, and bytes that are on their way, at once.
- **PXG-3, the console.** Storage → Agents: pair with a code, see what is there and what each offers, rename, revoke after reading what that does to the photos on it. Add storage has "Folder at home", a connection can be moved to another agent, and AI offers the computers that have a machine-learning server.
- **PXG-4, folders.** On the machine, on SMB (version 2 and up, signed or encrypted) and SFTP (with the server's key confirmed when the folder is added). A path cannot leave its folder, nor can a link lead out of it. A file is written beside its name and renamed when it is whole. A disk that is not there, or another in its place, is told from an empty folder by a marker file with an id (risk PXG-C). Changes of names that have begun are seen through, so none takes effect after a newer write.
- **PXG-5, home storage.** Provider `home-agent`, tier cold. It passes the conformance suite that every provider passes. While the machine is away its copies are neither lost nor bad: they count for seven days, then photos get another copy elsewhere until it is back, shards too. After that no other copy is deleted on their strength. A computer that will never be back can be emptied and removed. The same folder is one connection, also through another agent or protocol.
- **PXG-6, a model at home.** Provider `immich-ml-home`, for faces and text: the question goes to the one address its user set, and the address is never told to us. Locked photos are not sent, as with every model.
- **PXG-7, large videos.** The agent takes the jobs that PXU-9 left waiting, and gives back a picture and a copy of at most 95 MB that plays everywhere, without the place it was filmed. ffmpeg gets fixed arguments, one local file and no network, with limits on time and, on Linux, memory and what it writes.

## How it was tested
With the agent as a process of its own against the real Workers in Cloudflare's runtime on one machine (`tests/photos-worker/e2e/agent.mjs`):

| What | Against what |
|---|---|
| Pairing, revoking, a line that goes dead, a restart | real |
| Folders: the conformance suite on each kind | a local disk (the folder tests also on NTFS that ignores case), a real Samba server, a real OpenSSH server |
| A 2 GB file up and down, the agent killed half way | real; 44 MB of memory at most, no half file, the upload went on |
| Faces and text | the real Immich machine-learning container, v4.0.1, and a stand-in for its failures |
| A 2.2 GB video, the agent killed half way | real ffmpeg; the video was generated |
| A person's own files, taken in as photos (PXM-1) | the real Workers' code in Jest, the agent in memory: the photo deleted, the storage emptied, removed, evened out or no longer needed, also after a move and with two connections in one folder |
| The console | a real browser, axe on every page; the agents there are in memory |

On stage (`tests/photos-worker/stage/agents.mjs`), after the deploy: a real agent was paired, killed and started again, its empty folder was added as storage and removed, and the agent was revoked. On prod only that nobody gets in without a token.

**That found what the runs above could not.** They reach the Workers over plain HTTP. Over HTTPS the agent of #74 offered HTTP/2, which it does not speak, and Cloudflare took the offer: it could not even pair. It offers only HTTP/1.1 now, and a test has it talk to a server that knows both. An agent built from #74's code has to be built again; none was published.

An independent review of the code looked for ways around its promises. What it found was put right, most of it with a test: an unplugged disk could look empty for five seconds, bytes on their way outlived a revoked agent, an agent could send more than it was asked for, a full disk used up every video's tries, and a kill during an overwrite on SMB could leave a file without its name. Further reading by the sessions of the other epics found more, also put right with tests: a rename that changed only the case of a name, or went through a linked folder, could delete the file; a photo's last good copy could go unread because one on a computer that was away was counted; a called-off delete could land after a newer write.

## Not verified
- **macOS and Windows.** The programs compile and are vetted; nobody ran them. Neither did anyone run the start-up files for launchd and the Task Scheduler.
- **A real update.** Signing, checking and swapping are tested with a throwaway key, not between two published releases.
- **Photos, faces and videos on stage.** No photo went to a home folder there, and neither a model nor a video was asked for. Large files have not passed through Cloudflare's network, only through its runtime on one machine.
- **A real home.** No NAS, no Wi-Fi, no months of running.

## Open for the owner
- **The signing key.** Make it as `apps/agent/docs/runbook.md` says, keep it offline, and put it in the `agent-release` environment. Until then updates are off.
- **The first release**, by starting the workflow with `publish`. Until then people build the program themselves.
- **Certificates.** macOS and Windows warn about a program from an unknown developer. Apple's and Microsoft's certificates cost money.

## Departures from the design
- **The channel carries words, not bytes.** The design had `read` and `write` in it. A WebSocket through a Durable Object has no way to say "slow down", and a message has a size limit.
- **A WebSocket only,** no long-poll beside it. HTTPS on port 443 is what a home network lets out.
- **The Durable Object decides whether a token is good,** and the database is for people to look at. Revoking then needs no cache to run out.
- **A place on the agent is a folder's name,** never a path. What is behind it is known on the machine alone.
- **Videos are asked for, not sent.** The agent polls for jobs (PXU-9) while its channel is open. A job is a lease of fifteen minutes; an agent that is gone loses it.
- **Only `/predict`** of the machine-learning server is reached, and only for faces and text. Captions need another kind of model.
- **ffmpeg has no limit on memory or file size on macOS and Windows,** where there is no simple one; the limit on time holds.

## Known limits
- Photos already in a folder that PixelRoll may write to are not seen, except in its own `pixelroll` folder there. To bring them in, offer the folder with `--read-only`.
- Two different folders on one NAS, offered by two agents, count as two places. So does an outer folder that was added after one inside it. PixelRoll cannot tell; the guide says not to do it.
- A backup at home that is away for more than a week, with nothing else to take its place, keeps other storage from being emptied until it is back, emptied itself, or joined by a spare.
- A file server that answers nothing for two minutes and then still acts can undo a newer write.
- A photo that waited for a model at home may go on up to three hours after the machine is back, unless somebody presses the check button beside the model.
- An SMB server resolves links by its own settings; one that hides them from its clients hides them from the agent.
- Without POSIX rename (SMB, some SFTP servers), a file that is replaced steps aside for a moment. If the agent is killed just then, the old file gets its name back the next time anyone looks.
- When a backup at home is away for more than a week and there is no spare, the photo is shown as short of a copy: the other connections already hold theirs.
- An unmounted read-only folder that is not empty underneath cannot be told from the real one.
