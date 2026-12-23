# What to tell other projects

Found while testing PixelRoll with other people's clients (PXU-7). Nothing here has been sent: sending it is for the repository's owner.

## Immich: a client should honour `max-append-size`, and start with an empty request

For a comment on immich-app/immich#22385, or for whoever adds resumable uploads to the app:

> We run a server that speaks the resumable-upload API of v4 (`/api/uploads`) behind Cloudflare. Two things in the draft matter to a server like that, and it would help if the app's client did both:
>
> 1. **Honour `max-append-size` in `Upload-Limit`.** Cloudflare refuses a request body over 100 MB on its Free and Pro plans, before the server sees it. This is also true for an Immich server behind a Cloudflare tunnel. A client that sends the file in several `PATCH` requests of at most `max-append-size` works there, and needs only one request where there is no limit.
> 2. **Start with `Upload-Complete: ?0` and an empty body** when the file is large. Many proxies, Cloudflare Workers among them, do not pass on interim `104` responses, so a client that sends everything in the first request does not learn the upload's address before the connection is lost, and has to begin again.
>
> The server could also send `max-append-size` from a setting, for people behind such a proxy.

## tus-js-client: a file from Node never says which part is the last

For an issue on tus/tus-js-client (4.3.1):

> With `protocol: 'ietf-draft-05'` and a `fs.ReadStream` as the input, the last `PATCH` has `Upload-Complete: ?0`, so a server never learns that the upload is complete, although `onSuccess` is called. With a `Buffer` it is `?1`.
>
> `FileSource.slice` in `lib/node/sources/FileSource` works out `done` from the size of the slice: `stream.size >= this.size`. That is true only when the whole file is one part. It should compare where the slice ends: `end >= this.size`, as `BufferSource` does.
>
> Setting `chunkSize` smaller than the file is enough to see it.
