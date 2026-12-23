# agent: runbook

## Build and test

`pnpm --filter @saas/agent build` writes `dist/agent`. `… test`, `… typecheck` (vet, for three systems) and `… lint` (gofmt) are what CI runs. Without Go they say so and pass; CI fails.

## Make a release

Only the repository's owner can. In GitHub: Actions → Agent release → Run workflow, on `main`, with the version. Leave "publish" off to try it: the run builds everything and keeps it as an artifact for a week. To look at the same files on your own machine:

```bash
node apps/agent/scripts/release.mjs --version 0.1.0 --out /tmp/agent
```

Two people building the same commit with the same Go version get the same checksums.

## Turn on automatic updates

They are off until there is a signing key. To make one, on a computer you trust:

```bash
openssl genpkey -algorithm ed25519 -out agent-signing.pem
```

Create the environment `agent-release` in the repository's settings, allow only `main`, add yourself as required reviewer, and put the file's content in its secret `AGENT_SIGNING_KEY`. Keep a copy offline. The public half is built into each release from then on. Agents from before that must be updated by hand once.

Losing the key means that agents must be updated by hand to a release with a new one. If somebody else may have it, delete the secret and the `agent-latest` release at once: agents then find no updates.

macOS and Windows warn about programs that are not signed with a paid certificate from Apple or for Windows. There is none.

## A disk that ignores case

macOS and Windows take `IMG.JPG` and `img.jpg` for one name. To run the folder tests on such a disk elsewhere, name a folder on one. On Linux an NTFS image does:

```bash
truncate -s 700M nt.img && mkntfs -q -f -F nt.img
sudo lowntfs-3g -o ignore_case,uid=$(id -u) nt.img /mnt/nocase
PIXELROLL_TEST_NOCASE_DIR=/mnt/nocase go test ./internal/folder
```
