# pixelroll-storage-hub — design

Refines the grand design (`../pixelroll-photos-hub/design.md`). Worker and package names are confirmed against the bootstrapped repository when the first task of this epic starts.

## 1. The resource
Reuses `connection`, `file_entry` and `transfer` from the grand design §1.3. Adds `connection_probe` (id `prb_…`: connection_id, kind auth|quota|latency|write, ok, latency_ms, at) and `adapter_capability` in the manifest: `quota_api`, `checksum_kind`, `object_lock`, `presign`, `upload_session`, `max_part_bytes`, `rate_limit_hint`. Limits per instance: 50 connections per user, 20 per pool (config, raisable).

## 2. The API
Platform routes of grand design §2.2 under `/v1/organizations/{org}/storage/connections`, plus `POST …/connections/{con}:reauth`, `POST …/connections/{con}:probe`, `GET …/connections/{con}/files?prefix=` (file index browse), `POST …/transfers` (copy/move between connections, verify before delete). Errors: `connection_tripped`, `quota_exceeded`, `scope_insufficient`, `provider_rate_limited`.

## 3. The console
Storage → Connections: add (manifest picker), detail page with health history, quota vs cap, breaker state, probes, re-auth, pause, drain. Browse files of a connection. Covered with the console epic (PXC) for layout.

## 4. Events, secrets, and integrations
Manifests: `s3-compatible` (endpoint, region, bucket, access key; presets for R2, AWS, B2, Wasabi, Storj, iDrive e2, Hetzner, Scaleway, MinIO, Garage, Ceph, GCS interop), `google-drive` (OAuth, `drive.file` default, broad scope opt-in), `dropbox` (OAuth, app folder or full), `onedrive` (OAuth, personal and business), `webdav` (URL + basic/app password), later `box`, `pcloud`, `azure-blob`. Audit events `storage.connection.*`. Checksums: Drive `md5Checksum`, Dropbox `content_hash`, OneDrive `quickXorHash`, S3 ETag (single-part) or stored SHA-256.

## 5. Out of scope
Placement decisions (placement epic PXP), upload sessions for large files (PXU), home-agent protocols SFTP/SMB (PXG), import sources (PXM), iCloud/Amazon Photos/Proton (no API).
