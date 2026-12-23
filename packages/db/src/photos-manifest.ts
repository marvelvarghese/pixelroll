import type { MigrationManifest } from "./types.js";

// Photos shards (design §1.5) are separate D1 databases with their own
// migration ledgers. The runner applies `photosControlManifest` to the control
// shard and `photosIndexManifest` to every index shard named in the
// cloudflare-d1 wiring (`photos_control_id`, `photos_idx_NN_id`). Paths are
// relative to the migrations directory, as in `manifest.ts`.

export const photosControlManifest: MigrationManifest = {
  version: 1,
  migrations: [
    {
      id: "photos_control_000_tracking",
      context: "control",
      path: "photos-control/000_tracking/up.sql",
      checksum: "c7f11499fa82d6fd2baa1af7fc75eeb73cd7be252af2e56841509c66001d638b",
      description: "Migration tracking table for the photos control shard",
    },
    {
      id: "photos_control_001_core",
      context: "photos",
      path: "photos-control/001_photos_control_core/up.sql",
      checksum: "127cc422a40012a22733253e823d4af5036b60015d4ae005c522281994855148",
      description: "Photos control shard: tenants, libraries, members, storage connections, pools, policies, transfers",
    },
    {
      id: "photos_control_002_scrub_runs",
      context: "storage",
      path: "photos-control/002_scrub_runs/up.sql",
      checksum: "77f1f062722d8747a52d6e484971f93e40065410e51b55089de0ee2fbcb0a8a1",
      description: "Scrub runs: one row per pass over a tenant's copies",
    },
    {
      id: "photos_control_003_immich_servers",
      context: "photos",
      path: "photos-control/003_immich_servers/up.sql",
      checksum: "a37a39f451f630ad313a5068ecd20a584da47e827daf7f3dac75b078c565bbea",
      description: "Virtual Immich servers: servers, their libraries and members, hashed sessions and API keys",
    },
    {
      id: "photos_control_004_immich_auth",
      context: "photos",
      path: "photos-control/004_immich_auth/up.sql",
      checksum: "57629195091629e64d4909f12b59953eb1f0135ae15eed2f341eae9dc16d81d9",
      description: "Immich sign-in: app passwords (PBKDF2), one-time OAuth codes, and app users per server",
    },
    {
      id: "photos_control_005_connection_probes",
      context: "storage",
      path: "photos-control/005_connection_probes/up.sql",
      checksum: "c4755530bad39bcb778e95f5fa37d5f1f5d26519c6fe7021b475086ba63f3de7",
      description: "Connection probes: what each check of a storage connection found",
    },
    {
      id: "photos_control_006_connection_health",
      context: "storage",
      path: "photos-control/006_connection_health/up.sql",
      checksum: "3925053b4a11a0b5763c98a00746cb8512ebd34205a6c8413c3108a8d360726d",
      description: "Connection health: who to tell, why a breaker is open, the last check and its latency",
    },
    {
      id: "photos_control_007_connection_creator",
      context: "storage",
      path: "photos-control/007_connection_creator/up.sql",
      checksum: "fa01ce650525a59e8c59f9ad6af5e87a003480bf4bd4267ead491e2e700dad9c",
      description: "Index for the limit on storage connections per person",
    },
    {
      id: "photos_control_008_transfer_files",
      context: "storage",
      path: "photos-control/008_transfer_files/up.sql",
      checksum: "da7e0662ce617448832b33b430d36318187dfccdb0c600fa05c5a2d064be87fe",
      description: "What each storage transfer moves, and the proof of its copy",
    },
    {
      id: "photos_control_010_placement",
      context: "storage",
      path: "photos-control/010_placement/up.sql",
      checksum: "180c1c3881dfed244ca74f0e777cda5be9653db953d188d760c762088adcb94d",
      description: "A tenant's default policy, and which photo's copy a transfer makes",
    },
    {
      id: "photos_control_011_scrub_findings",
      context: "storage",
      path: "photos-control/011_scrub_findings/up.sql",
      checksum: "d6c9f1d61ece54170516768521f47914a529c90c7dfc7cf60992a90d8ff57efe",
      description: "What each scrub looked at, and the copies it found missing or damaged",
    },
    {
      id: "photos_control_012_rebalance",
      context: "storage",
      path: "photos-control/012_rebalance/up.sql",
      checksum: "d06ce1eb1889ff67f8b44bfb086f0c5e8e39ed464a712fdec5446be8d934d371",
      description: "Rebalancing: what was asked for, how far it is; and when draining began and ended",
    },
    {
      id: "photos_control_013_connection_setting",
      context: "storage",
      path: "photos-control/013_connection_setting/up.sql",
      checksum: "b0635a2859440a74f578d3f8f6901899876d4744454ad8dbe187d2109c30a529",
      description: "What the owner of a connection set for it: how long its trash is kept",
    },
    {
      id: "photos_control_014_object_lock",
      context: "storage",
      path: "photos-control/014_object_lock/up.sql",
      checksum: "06fe60e654c15a73e6d991e617e93b9234fc53f9593196f2cf3efb351085bb98",
      description: "Whether a connection's bucket has Object Lock",
    },
    {
      id: "photos_control_015_shard_transfers",
      context: "storage",
      path: "photos-control/015_shard_transfers/up.sql",
      checksum: "a7c638e74a4d6edf5bed62445cac4be06a7c6fd380131dbdee1f4f78170e6b61",
      description: "Transfers that make a photo's shards, or a copy from them",
    },
    {
      id: "photos_control_016_library_encryption",
      context: "photos",
      path: "photos-control/016_library_encryption/up.sql",
      checksum: "297b9afa48a7304d1b9fbeb49f30ec2ace1e531e799e99e2972c45b64246e2a5",
      description: "Libraries encrypted in people's own apps: their wrapped keys",
    },
    {
      id: "photos_control_020_shared_links",
      context: "photos",
      path: "photos-control/020_shared_links/up.sql",
      checksum: "70d71582b6e23b469d72f7518875660f08b0445a3922dd8699f21b8dbfef61dd",
      description: "Shared links to an album or photos, by the hash of their key",
    },
  ],
};

export const photosIndexManifest: MigrationManifest = {
  version: 1,
  migrations: [
    {
      id: "photos_index_000_tracking",
      context: "control",
      path: "photos-index/000_tracking/up.sql",
      checksum: "c7f11499fa82d6fd2baa1af7fc75eeb73cd7be252af2e56841509c66001d638b",
      description: "Migration tracking table for a photos index shard",
    },
    {
      id: "photos_index_001_core",
      context: "photos",
      path: "photos-index/001_photos_index_core/up.sql",
      checksum: "634466f3607f93e43003d74c2f1c4c5ae0f46ed516bbbd64123056f471f84058",
      description: "Photos index shard: assets, bucket counts, derivatives, replicas, albums, change feed, device cursors, file index",
    },
    {
      id: "photos_index_002_file_index",
      context: "storage",
      path: "photos-index/002_file_index/up.sql",
      checksum: "13eaf7237434982dbdd4ec1d8ec4db6440ca715a5f75d1d85d5d19fc7760bd23",
      description: "File index: what each storage connection holds, by the provider's own id",
    },
    {
      id: "photos_index_003_replica_path",
      context: "storage",
      path: "photos-index/003_replica_path/up.sql",
      checksum: "ed9512d446297c86e7c4595fd605d2b803c38825938181786e2316ead4ff3c6b",
      description: "Index for finding the photo a stored file is a copy of",
    },
    {
      id: "photos_index_010_repairs",
      context: "storage",
      path: "photos-index/010_repairs/up.sql",
      checksum: "31afc814fa02ad3088538d00e137bfa25cc702b8eec9c9b0651cc4135c989e02",
      description: "The repair queue: photos without the copies they should have",
    },
    {
      id: "photos_index_011_pages",
      context: "storage",
      path: "photos-index/011_pages/up.sql",
      checksum: "cb877e4c460779a74500f96e44ba0e418d75bc3252eb4ddf434431ffed6e8f21",
      description: "Indexes for going over a tenant's photos and copies by id",
    },
    {
      id: "photos_index_012_copy_moves",
      context: "storage",
      path: "photos-index/012_copy_moves/up.sql",
      checksum: "e2a459ea313194c28f3675654c86711645dee0a89f2a02e54bb6ec4d444ad26b",
      description: "Copies that go once the photo has one somewhere else",
    },
    {
      id: "photos_index_013_trash_files",
      context: "storage",
      path: "photos-index/013_trash_files/up.sql",
      checksum: "37f579bcf48604796c67184fa34ae52988f07c3f9c239780977b3de0766c9a42",
      description: "Files of deleted photos, in the trash folder of the connection they are on",
    },
    {
      id: "photos_index_014_shards",
      context: "storage",
      path: "photos-index/014_shards/up.sql",
      checksum: "7dcb245b6023a5e44e8606a3d0dfe829144ee005bfb9f641becd84b989dc02b6",
      description: "Photos kept as shards: how each was cut, and where its shards are",
    },
    {
      id: "photos_index_015_asset_encryption",
      context: "photos",
      path: "photos-index/015_asset_encryption/up.sql",
      checksum: "77a23c6a4f41c0634fab7b79c17a808945297720225e94f318ea3439ffbe0139",
      description: "Photos whose files are encrypted, and their sealed metadata",
    },
    {
      id: "photos_index_020_asset_media",
      context: "photos",
      path: "photos-index/020_asset_media/up.sql",
      checksum: "5d830ccb8e08089c2da422eabeae95d4bc267fc74148788f4151da6d4d779ee1",
      description: "What the asset pipeline made of a file: still, playback, live photo parts; and the jobs not done yet",
    },
    {
      id: "photos_index_021_sharing",
      context: "photos",
      path: "photos-index/021_sharing/up.sql",
      checksum: "b27d4af97314a74cc581d0156b17c1e0c2e3a77c74444b981fc67d70d58ded91",
      description: "Album members and settings, activities (likes and comments), and partners",
    },
    {
      id: "photos_index_022_library_features",
      context: "photos",
      path: "photos-index/022_library_features/up.sql",
      checksum: "82fd11cb7736897b442b9b26db77c30815e2e6e408439e13d12bdb5726e32d3c",
      description: "Tags, stacks, memories, places, folders, edits by hand, and files still to be deleted",
    },
  ],
};
