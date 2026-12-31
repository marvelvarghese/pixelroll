// The tables the tenancy layer may touch, and their columns. A query can only
// name what is listed here, so no caller-supplied string reaches SQL as an
// identifier. Every table carries tenant_id (design §1).

export const CONTROL_TABLES = {
  photos_library: ["id", "tenant_id", "name", "policy_id", "home_connection_id", "ai_optin", "created_at"],
  photos_library_encryption: ["library_id", "tenant_id", "key_id", "key_check", "kdf", "wrapped_key", "created_by", "created_at", "updated_at", "withdrawn_at"],
  photos_library_member: ["tenant_id", "library_id", "user_id", "role"],
  photos_shared_link: [
    "id", "tenant_id", "owner_id", "kind", "album_id", "key_hash", "password_hash", "description", "allow_upload", "allow_download",
    "show_metadata", "uploads", "misses", "refuse_until", "expires_at", "created_at", "updated_at",
  ],
  photos_shared_link_asset: ["link_id", "tenant_id", "asset_id"],
  photos_ai_connection: [
    "id", "tenant_id", "provider", "integration_ref", "label", "endpoint", "models", "tasks", "call_cap", "state", "created_by",
    "created_at", "updated_at",
  ],
  photos_upload: [
    "id", "tenant_id", "user_id", "library_id", "asset_id", "connection_id", "size_bytes", "checksum_sha1", "about", "wanted", "state", "error",
    "result_id", "expires_at", "created_at", "updated_at",
  ],
  photos_camera_folder: ["id", "tenant_id", "user_id", "library_id", "connection_id", "folder", "state", "reason", "checked_at", "created_at"],
  storage_connection: [
    "id", "tenant_id", "provider", "integration_ref", "label", "root_path", "mode", "role", "cap_bytes", "priority",
    "failure_domain", "tier", "health_score", "breaker", "quota_used", "quota_total", "quota_read_at", "state",
    "created_at", "updated_at",
  ],
  home_agent: ["id", "tenant_id", "name", "token_hash", "state", "version", "system", "abilities", "last_seen_at", "created_by", "created_at", "updated_at"],
  home_agent_code: ["code_hash", "tenant_id", "name", "created_by", "expires_at", "created_at"],
  storage_connection_probe: ["id", "tenant_id", "connection_id", "kind", "ok", "latency_ms", "error", "at"],
  storage_connection_health: ["connection_id", "tenant_id", "created_by", "alert_email", "breaker_reason", "tripped_at", "latency_ms", "checked_at", "updated_at"],
  storage_pool: ["id", "tenant_id", "name", "strategy", "created_at"],
  storage_pool_member: ["tenant_id", "pool_id", "connection_id"],
  storage_policy: ["id", "tenant_id", "name", "version", "rules", "created_at"],
  storage_setting: ["tenant_id", "default_policy_id", "updated_at"],
  storage_transfer_copy: ["transfer_id", "tenant_id", "asset_id", "derivative_id", "replaces", "checksum_sha1"],
  immich_server: [
    "id", "tenant_id", "name", "slug", "hostname", "custom_hostname", "state", "app_major_pinned", "oauth_enabled",
    "created_by", "created_at", "updated_at",
  ],
  immich_server_library: ["tenant_id", "server_id", "library_id", "as_default"],
  immich_server_member: ["tenant_id", "server_id", "user_id", "role"],
  immich_server_access: ["server_id", "tenant_id", "everyone", "updated_at"],
  immich_sync_ack: ["session_id", "type", "tenant_id", "server_id", "user_id", "ack", "updated_at"],
  immich_shared_link: ["link_id", "tenant_id", "server_id", "sealed_key", "slug", "created_at"],
  immich_session_device: ["session_id", "tenant_id", "server_id", "user_id", "os", "app_version", "parent_id", "expires_at", "resync"],
  immich_hostname: ["server_id", "tenant_id", "hostname", "provider_id", "state", "record", "problem", "created_at", "checked_at"],
  immich_session: ["id", "tenant_id", "server_id", "user_id", "token_hash", "device_id", "device_type", "last_seen_at", "created_at"],
  immich_app_password: ["id", "tenant_id", "server_id", "user_id", "email", "label", "password_hash", "created_at", "last_used_at"],
  immich_oauth_code: ["code_hash", "tenant_id", "server_id", "user_id", "email", "redirect_uri", "code_challenge", "expires_at"],
  immich_user: ["tenant_id", "server_id", "user_id", "email", "name", "created_at"],
  immich_api_key: ["id", "tenant_id", "server_id", "user_id", "key_hash", "name", "permissions", "created_at"],
  storage_scrub_run: ["id", "tenant_id", "kind", "started_at", "finished_at", "checked", "ok", "missing", "mismatch", "errors", "repaired"],
  storage_rebalance: ["id", "tenant_id", "pool_id", "connection_id", "reason", "state", "after_id", "planned", "moved", "bytes", "freed", "asked_by", "started_at", "finished_at"],
  storage_drain: ["connection_id", "tenant_id", "copies", "started_at", "finished_at"],
  storage_connection_setting: ["connection_id", "tenant_id", "trash_days", "updated_at"],
  storage_connection_lock: ["connection_id", "tenant_id", "object_lock", "asked_at"],
  storage_transfer_shard: ["transfer_id", "tenant_id", "shard_index", "k", "m"],
  storage_scrub_scope: ["run_id", "tenant_id", "connection_id", "reason", "asked_by"],
  storage_scrub_finding: ["run_id", "replica_id", "tenant_id", "connection_id", "asset_id", "state", "found_at", "repaired_at"],
  storage_transfer_file: [
    "transfer_id", "tenant_id", "source_ref", "source_name", "target_name", "size_bytes", "began", "target_ref", "checksum",
    "checksum_kind", "sha256", "verified_by", "not_before", "finished_at", "created_by",
  ],
  storage_transfer: [
    "id", "tenant_id", "kind", "priority", "asset_id", "from_connection_id", "to_connection_id", "state", "attempts",
    "error", "created_at", "updated_at",
  ],
} as const;

export const INDEX_TABLES = {
  photos_asset: [
    "id", "tenant_id", "library_id", "owner_id", "checksum_sha1", "kind", "mime", "size_bytes", "original_name",
    "taken_at", "tz", "width", "height", "duration_ms", "exif", "geo_lat", "geo_lon", "favourite", "archived",
    "trashed_at", "visibility", "replica_state", "pipeline_state", "device_asset_id", "device_id", "created_at",
    "updated_at",
  ],
  photos_asset_encryption: ["asset_id", "tenant_id", "library_id", "key_id", "file_id", "plain_bytes", "metadata"],
  photos_asset_media: [
    "asset_id", "tenant_id", "library_id", "still", "playback", "content_id", "motion_asset_id", "motion_offset",
    "motion_length", "reason", "processed_at",
  ],
  photos_job: ["tenant_id", "asset_id", "kind", "library_id", "state", "attempts", "reason", "updated_at"],
  photos_media_job: ["asset_id", "tenant_id", "library_id", "state", "attempts", "reason", "lease", "lease_until", "updated_at"],
  photos_bucket_count: ["tenant_id", "library_id", "bucket", "n"],
  photos_derivative: ["id", "tenant_id", "asset_id", "kind", "model_id", "mime", "width", "height", "size_bytes", "created_at"],
  photos_replica: [
    "id", "tenant_id", "asset_id", "derivative_id", "connection_id", "path", "provider_checksum", "checksum_kind",
    "sha256", "size_bytes", "state", "locked_until", "shard_index", "encrypted", "verified_at", "created_at",
  ],
  photos_erasure: ["asset_id", "tenant_id", "k", "m", "size_bytes", "sha256", "checksum_sha1", "sums", "created_at"],
  photos_shard: ["id", "tenant_id", "asset_id", "shard_index", "connection_id", "path", "provider_checksum", "checksum_kind", "sha256", "size_bytes", "state", "verified_at", "created_at"],
  photos_asset_lock: ["asset_id", "pool_id", "tenant_id", "locked_until", "mode", "created_at"],
  photos_copy_move: ["replica_id", "tenant_id", "asset_id", "connection_id", "to_connection_id", "rebalance_id", "size_bytes", "created_at"],
  photos_trash_file: ["id", "tenant_id", "connection_id", "path", "name", "size_bytes", "provider_checksum", "state", "deleted_at", "locked_until", "attempts", "error", "not_before"],
  photos_repair: ["asset_id", "tenant_id", "library_id", "risk", "held", "missing", "reason", "attempts", "not_before", "updated_at"],
  photos_ai_job: [
    "tenant_id", "library_id", "asset_id", "task", "state", "priority", "attempts", "not_before", "error", "model_id",
    "created_at", "updated_at",
  ],
  photos_ai_result: ["seq", "id", "tenant_id", "library_id", "asset_id", "task", "model_id", "connection_id", "body", "tags", "created_at"],
  photos_face: [
    "seq", "id", "tenant_id", "library_id", "asset_id", "model_id", "image_width", "image_height", "x1", "y1", "x2", "y2", "score",
    "embedding", "person_id", "placed", "by_user", "created_at",
  ],
  photos_person: ["id", "tenant_id", "library_id", "name", "birth_date", "hidden", "favourite", "color", "cover_face_id", "created_at", "updated_at"],
  photos_people_change: ["seq", "tenant_id", "library_id", "entity", "entity_id", "op", "at"],
  photos_album: ["id", "tenant_id", "owner_id", "name", "description", "cover_asset_id", "shared", "created_at", "updated_at"],
  photos_album_asset: ["tenant_id", "album_id", "asset_id", "added_by", "added_at"],
  photos_album_member: ["tenant_id", "album_id", "user_id", "role", "added_by", "added_at"],
  photos_album_setting: ["album_id", "tenant_id", "activity", "sort"],
  photos_activity: ["id", "tenant_id", "album_id", "asset_id", "user_id", "kind", "body", "created_at"],
  photos_partner: ["tenant_id", "sharer_id", "shared_with_id", "in_timeline", "created_at"],
  photos_tag: ["id", "tenant_id", "owner_id", "name", "color", "created_at", "updated_at"],
  photos_asset_tag: ["tenant_id", "tag_id", "asset_id", "added_at"],
  photos_stack: ["id", "tenant_id", "owner_id", "primary_asset_id", "created_at", "updated_at"],
  photos_stack_asset: ["asset_id", "tenant_id", "stack_id"],
  photos_memory: ["tenant_id", "owner_id", "day", "saved", "hidden", "seen_at", "updated_at"],
  photos_tidy_keep: ["tenant_id", "owner_id", "asset_id", "created_at"],
  photos_trip_answer: ["tenant_id", "owner_id", "first_day", "last_day", "created_at"],
  photos_asset_place: ["asset_id", "tenant_id", "library_id", "city", "state", "country"],
  photos_asset_folder: ["asset_id", "tenant_id", "library_id", "folder"],
  photos_asset_edit: ["asset_id", "tenant_id", "edits", "updated_by", "updated_at"],
  photos_picture_edit: ["asset_id", "tenant_id", "library_id", "picture_id", "settings", "revision", "updated_by", "updated_at"],
  photos_file_delete: ["id", "tenant_id", "connection_id", "path", "size_bytes", "attempts", "error", "not_before", "created_at"],
  photos_change: ["seq", "id", "tenant_id", "library_id", "entity", "entity_id", "op", "at"],
  photos_device_cursor: ["tenant_id", "user_id", "device_id", "stream_type", "cursor", "acked_at"],
  storage_file: ["tenant_id", "connection_id", "ref", "name", "size_bytes", "checksum", "checksum_kind", "modified_at", "scan"],
  photos_camera_file: ["tenant_id", "folder_id", "ref", "version", "upload_id", "attempts", "retry_at", "at"],
  photos_adopted_file: ["tenant_id", "connection_id", "path", "asset_id", "import_id", "adopted_at"],
  photos_import: ["id", "tenant_id", "library_id", "user_id", "kind", "source", "options", "state", "phase", "cursor", "run", "waits", "problem", "credential_ref", "created_at", "updated_at", "finished_at"],
  photos_import_item: ["tenant_id", "import_id", "ref", "name", "size_bytes", "state", "reason", "asset_id", "attempts", "detail", "upload_id", "updated_at"],
  photos_import_set: ["tenant_id", "import_id", "ref", "kind", "name", "description", "next"],
  photos_import_member: ["tenant_id", "import_id", "set_ref", "item_ref"],
  photos_import_file: ["tenant_id", "import_id", "part_of", "dir", "name", "zip", "at", "packed", "size", "method", "crc"],
  photos_import_album: ["tenant_id", "user_id", "ref", "album_id"],
  storage_file_entry: ["id", "tenant_id", "connection_id", "path", "size", "provider_checksum", "mtime", "seen_at"],
} as const;

/**
 * How a copy's checksum is written in photos_replica. Its rule was made before
 * there was a provider with SHA-1 (Box), and SQLite cannot change a rule in
 * place. The kind is not needed to check a copy: what the provider says now is
 * compared with what it said then, which is all an `etag` promises.
 */
export const replicaChecksumKind = (kind: string): string => (kind === "sha1" ? "etag" : kind);

export type ControlTable = keyof typeof CONTROL_TABLES;
export type IndexTable = keyof typeof INDEX_TABLES;
export type Table = ControlTable | IndexTable;

const COLUMNS: Record<string, readonly string[]> = { ...CONTROL_TABLES, ...INDEX_TABLES };

export function columnsOf(table: string): readonly string[] {
  const cols = COLUMNS[table];
  if (!cols) throw new TenancyError(`unknown table: ${table}`);
  return cols;
}

export class TenancyError extends Error {
  constructor(message: string) {
    super(`tenancy: ${message}`);
    this.name = "TenancyError";
  }
}
