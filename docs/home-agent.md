# The home agent

PixelRoll's home agent is a small program for a computer or NAS at home. With it, PixelRoll can

- keep copies of your photos in a **folder at home**: on that computer, on a NAS share (SMB), or on a server you reach with SSH (SFTP),
- find faces and read text with an **Immich machine-learning server** in your home network,
- make a thumbnail and a playable copy of **videos over 100 MB**, with ffmpeg.

You choose which of these it does. It opens every connection itself, so nothing has to be opened in your router, and it listens on nothing.

## What it can and cannot do

- PixelRoll can use only the folders you add, and knows them by the name you give them, not by where they are.
- It cannot run commands on your computer or look anywhere else. Links that lead out of a folder are refused.
- Passwords for a NAS or server stay on your computer, in a file that only your user can read.
- You can end it at any moment, on the computer or in PixelRoll.

Give it a user of its own if you can, with access to nothing but those folders.

## Install

There is no download yet: the first release has not been made. Until then, build it from the source, with [Go](https://go.dev/dl/) installed:

```bash
git clone https://github.com/marvelvarghese/pixelroll
cd pixelroll/apps/agent
CGO_ENABLED=0 go build -trimpath -o pixelroll-agent .
```

Put the program `pixelroll-agent` (on Windows `pixelroll-agent.exe`) where it can stay, for example `~/.local/bin` or `/usr/local/bin`. It needs nothing else, apart from ffmpeg for videos.

When there are releases, compare a download with its line in `SHA256SUMS` before you run it: `sha256sum pixelroll-agent-…` (macOS: `shasum -a 256 …`, Windows: `certutil -hashfile … SHA256`). macOS and Windows will warn that they do not know the developer, because the program is not signed with a certificate of theirs.

It was tested on Linux. For macOS and Windows it is built the same way but has not been tried there yet.

## Pair it

1. In PixelRoll, open **Settings → Storage → Agents** and choose **Pair a computer**. You get a code that works once, for ten minutes. You have to be an owner or admin of the workspace.
2. On the computer, run the command shown there:

   ```bash
   pixelroll-agent pair --server https://YOUR-API-ADDRESS
   ```

   and type in the code.

Only type in a code that you asked for yourself: the computer then works for the workspace the code came from.

## Say what it may use

### A folder for copies

```bash
pixelroll-agent folder add disk /mnt/photos
pixelroll-agent folder add nas //nas/photos/pixelroll --user me
pixelroll-agent folder add server sftp://me@server/srv/pixelroll --key ~/.ssh/id_ed25519
```

The first word after `add` is the name PixelRoll will see. For a NAS it asks for the password. For SFTP it shows the server's key once; compare it with `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` on the server.

Use an empty folder: PixelRoll may change and delete files in it. To bring in photos you already have, offer their folder with `--read-only`: PixelRoll then sees all of it and changes nothing. Add it as storage, then choose it under **Settings → Import**. If the computer goes off during an import, the import waits for it, for almost two days. After that, press **Go on** when it is back. In any other folder it looks only at the folder `pixelroll` in it.

Then add the folder in PixelRoll, under **Settings → Storage → Add storage → Folder at home**. Leave the hidden file `.pixelroll-folder` where it is: it is how the agent knows that the right disk is connected.

Two copies on one disk or one NAS are lost together. PixelRoll refuses to add a folder twice, also when another computer offers it or when it lies in one you added before. It cannot tell that two separate folders are on the same NAS when two computers offer them: do not use those as each other's backup.

### Faces and text

If you run [Immich's machine-learning container](https://docs.immich.app/guides/remote-machine-learning/), tell the agent where it is:

```bash
pixelroll-agent ml set http://192.168.1.20:3003
```

and add it in PixelRoll under **Settings → AI → Connect a model**, as **Immich machine learning at home**. PixelRoll sends previews of the photos in libraries for which you turn it on. Locked photos are never sent.

### Large videos

```bash
pixelroll-agent transcode on
```

needs ffmpeg (`apt install ffmpeg`, `brew install ffmpeg`, or [ffmpeg.org](https://ffmpeg.org/download.html)). A video is fetched, worked on in your temporary folder and deleted again; with `--work-dir /big/disk` you choose another place. It needs room for your largest video and a little over 1 GB. ffmpeg runs after everything else on the computer, and stops after four hours (`--max-minutes`).

## Start it with the computer

Try it first:

```bash
pixelroll-agent run
```

It says `connected`. Stop it with Ctrl+C, then:

```bash
pixelroll-agent service install
```

This writes a start-up file for your user (systemd on Linux, launchd on macOS) and shows the commands that turn it on. On Windows it shows the commands for the Task Scheduler. Run them.

Settings you change later are picked up by themselves within seconds.

## When the computer is off

Nothing is lost. PixelRoll reads your photos from their other copies, and what should be done at home waits. When the computer is back, it goes on by itself. Keep at least one more copy somewhere else: a photo that is only at home cannot be seen while the computer is off.

After seven days PixelRoll stops counting on the copies there and makes others, if you have storage with room for them: a second backup or a spare. Without any, photos show as short of a copy, and you cannot empty another storage until the computer is back. If it will never be back, open its storage in PixelRoll and choose **Empty it**, then remove it.

## See how it is

- **Settings → Storage → Agents** shows whether it is there, its version and what it offers.
- `pixelroll-agent folder check`, `ml check` and `transcode check` try each part.
- The log says why something did not work: `journalctl --user -u pixelroll-agent` on Linux, `agent.log` in its folder on macOS. `pixelroll-agent run --verbose` has a line for each piece of work. The log holds no password and no token.

Its settings are in `~/.config/pixelroll-agent` on Linux, `~/Library/Application Support/pixelroll-agent` on macOS and `%AppData%\pixelroll-agent` on Windows. Set `PIXELROLL_AGENT_DIR` to use another folder.

## Updates

This version does not update itself: the key that releases will be signed with does not exist yet. To update, replace the program and start it again. Later releases will be able to install newer ones by themselves, only when they carry that signature; `pixelroll-agent update auto off` switches that off.

## Remove it

```bash
pixelroll-agent unpair
pixelroll-agent service remove
```

then run the command it shows, and delete the program and its settings folder. If you cannot get at the computer, choose **Revoke** in **Settings → Storage → Agents**: from that moment the agent can do nothing more.

Your folders and the files in them stay as they are. Before you remove an agent for good, move the copies on it elsewhere: open the storage in PixelRoll and choose **Empty it**. Or keep the folder for another agent: pair the new computer, add the folder there, and choose it under **Reconnect** on the storage's page. A folder that another storage already uses is refused, because it would hold one copy and not two. If that other storage does not answer, PixelRoll asks you whether this is another place.
