# storage-adapters: architecture

- `types.ts`: the contract. `put`, `get` (with a range), `head`, `delete`, `overwrite`, `list` and `quota` are required; `startUpload`, `changes` and `presign` are optional, and `capabilities` says which a provider has. A file has a `path` (what the provider needs to reach it, opaque: an object key or a file id) and a `name` (where it sits under the connection's root, for people). Failures are an `AdapterError` whose `code` (`auth`, `scope`, `throttled`, `quota`, `not_found`, `conflict`, `unavailable`, `invalid`) is what callers act on.
- `hash.ts`: streaming MD5, SHA-1, SHA-256, Dropbox `content_hash` and OneDrive `quickXorHash`, and `provesContent`: whether a provider's report proves what it holds. An S3 ETag counts only when it matches the MD5 (risk PXH-B).
- `stream.ts`: `writeStream` sends a stream of known length in bounded memory: one `put` up to 8 MiB, the adapter's upload session above it. It hashes what passes through and says whether the provider's report proves the copy (`true`, `false`, or `null` for "read it back").
- `resumable.ts`: uploads that can stop anywhere and go on in another process (`resumable` on an adapter): `open`, `append`, `held` (what the provider says it has), `finish`, `cancel`, and `links` where a client may send the bytes itself. What `open` returns is plain data to save, and a secret: with Drive and OneDrive it holds an address that takes bytes without a credential.
- `pieces.ts`: resumable uploads for storage that takes a file only in one go (plain WebDAV, pCloud, Box under 20 MB): parts are files under `.pixelroll/uploads/` until all are there.
- `saved-hash.ts`: SHA-1, SHA-256, MD5, `content_hash` and `quickXorHash` whose state can be saved and restored, for a file that is read over several runs. About 15 times slower than the runtime's own, so it is used only for that and in browsers.
- `s3-presets.ts`: endpoints of the S3 services people connect.
- `conformance.ts`: the suite every adapter must pass, exported as `@saas/storage-adapters/conformance`, with no test framework in it.
- `copies.ts`, `scrub.ts`: writing several copies, reading the first to answer, and checking a copy.

Adapters never keep credentials: integrations custody mints them per call. They take a `fetch` so tests can stand in for the network.
