# upload-client

Sends a file of any size to a photo library (large-uploads design §2, §3), from a browser or the CLI: `uploadFile`. The bytes go straight to the person's storage where that takes them, and through PixelRoll where it does not. An upload that was cut off goes on when it is called again with the same file.

```ts
const { asset, duplicate } = await uploadFile(sdk.photoUploads, fileSource(file), { orgId, libraryId, signal, onProgress });
```

- Aborting `signal` stops sending and keeps the upload. `sdk.photoUploads.cancel` drops it.
- `sdk.photoUploads.list` gives a person's unfinished uploads, for a page to show after a restart. The browser must be given the file again: a page cannot reopen one by itself.
- `UploadFailed` means that the upload ended without a photo; its `code` and `message` say why.

## Depends on

- **contracts**, **sdk**: the upload routes.
- **storage-adapters**: only its SHA-1 (`/saved-hash`), which can hash a file of any size a little at a time. A browser's own cannot.

## Depended on by

- **cli**: `pixelroll photos upload`, for files over 50 MB.
- **photos-worker-tests**
