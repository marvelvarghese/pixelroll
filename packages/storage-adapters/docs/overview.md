# storage-adapters

How PixelRoll talks to every storage provider (storage-hub design §1): one small contract, `StorageAdapter`, and one adapter per provider behind it. Placement, photos and import see only the contract.

- **S3-compatible** (`s3.ts`): R2, S3, B2, MinIO and others, SigV4, path-style.
- **Google Drive** (`gdrive.ts`): files by id under the connection's folder; with full access, the rest of My Drive read-only.
- **Dropbox** (`dropbox.ts`): files by lower-cased path, in the app's folder or, with full access, anywhere.
- **OneDrive** (`onedrive.ts`): files by item id, in the app's folder; with full access, the rest read-only.
- **Box** (`box.ts`): files by id, in folders under PixelRoll's own; with full access, the rest is read too. No change list.
- **pCloud** (`pcloud.ts`): files by id, in folders under PixelRoll's own, on the account's own API server. Every call sends `logout` first, because pCloud signs in the connection and not the request.
- **Azure Blob** (`azure.ts`): one container, with a SAS token or the account's key; block uploads.
- **WebDAV** (`webdav.ts`): Nextcloud, ownCloud, Synology, Koofr and others.

## Depended on by

- **storage-hub-worker**
- **storage-adapters-tests**
