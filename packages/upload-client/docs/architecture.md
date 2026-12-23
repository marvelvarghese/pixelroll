# upload-client: architecture

One file, `src/index.ts`:

1. Read the file for its SHA-1 (`checksumOf`). The server uses it to know a file it has already, and an upload it was sent part of.
2. Start the upload. The answer is an upload, new or half done, or the photo that is this file.
3. Send what is missing. What has arrived is asked for before each go, never remembered. Directly: parts side by side at presigned addresses (S3 and what speaks it), or one piece after another at a session's address (Drive, OneDrive). Through PixelRoll: up to `sendBytes` at a time.
4. Say it is complete, and wait while the storage's copy is checked.

A storage that a web page cannot reach looks like a network that is down. When PixelRoll answers and the storage has failed twice without one success, the client goes on through PixelRoll.

It gives up after ten tries in a row that got nothing further. Waits double up to a minute, and do not run down while the browser says it is offline. An answer that is final (`not_found`, `quota_exceeded`, `checksum_mismatch` …) ends it at once.

Presigned addresses and session addresses are secrets. The client asks for them as it needs them, sends them no cookie or referrer, and puts them in no error.
