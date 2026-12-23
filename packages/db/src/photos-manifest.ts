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
      id: "photos_control_020_shared_links",
      context: "photos",
      path: "photos-control/020_shared_links/up.sql",
      checksum: "ac446c7883c3c628dd9ff435488ef2112e106c6805db5dd7566fce9f4d39a532",
      description: "Shared links to an album or photos, by the hash of their key",
    },
    {
      id: "photos_control_030_ai_connections",
      context: "photos",
      path: "photos-control/030_ai_connections/up.sql",
      checksum: "663b8f34c6e0b9f93218a5065f61aec309bb6fc937276493445019cb285bebba",
      description: "AI connections: a connected model, what its probe found it can do, and its monthly call cap",
    },
    {
      id: "photos_control_040_uploads",
      context: "photos",
      path: "photos-control/040_uploads/up.sql",
      checksum: "e43d50cb3d01fe9b6d574720a98d06769ddcbb5047c0ff8a4eee7b780d84ca2e",
      description: "Large uploads in progress: whose they are, for which library, and what they became",
    },
    {
      id: "photos_control_041_camera_folders",
      context: "photos",
      path: "photos-control/041_camera_folders/up.sql",
      checksum: "94a6f6056a8994f3c51c69c4eb24bc1048e369e370e5148d747ab35d186cacbf",
      description: "Folders that a phone's camera upload fills, whose large files become photos",
    },
    {
      id: "photos_control_060_immich_server_access",
      context: "photos",
      path: "photos-control/060_immich_server_access/up.sql",
      checksum: "18ccfddd01fc251659f3e5a531bd1abd64fe45a863cd2d834eb5f2ef7e4105d0",
      description: "Who may sign in to a virtual Immich server: everyone in the workspace, or chosen people",
    },
    {
      id: "photos_control_061_immich_devices",
      context: "photos",
      path: "photos-control/061_immich_devices/up.sql",
      checksum: "5e020390dc6d20b236d4a8b3b60bb3b65580458a501ce817ba4050e2021b056d",
      description: "Devices signed in to a virtual Immich server: system, app version, expiry, and whether to sync again",
    },
    {
      id: "photos_control_062_immich_hostnames",
      context: "photos",
      path: "photos-control/062_immich_hostnames/up.sql",
      checksum: "1ec4dac10164240d10b5b81758d091dfc349605a49300ef5517bbdea2de8095e",
      description: "A hostname of its owner's for a virtual Immich server",
    },
    {
      id: "photos_control_080_home_agents",
      context: "photos",
      path: "photos-control/080_home_agents/up.sql",
      checksum: "8748bf933cfd949e390648c3fa0602391b6e7e98327b751299df511e6ad60f6e",
      description: "Home agents: programs people run at home, by the hash of their token, and their one-time pairing codes",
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
    {
      id: "photos_index_030_ai_jobs",
      context: "photos",
      path: "photos-index/030_ai_jobs/up.sql",
      checksum: "1fb6bbe5da25b16f487aa40ff358ac6f891cfa502c4884759ccbdc8579a656e4",
      description: "AI jobs: one row per photo and task, the queue and the record of what was done",
    },
    {
      id: "photos_index_031_ai_results",
      context: "photos",
      path: "photos-index/031_ai_results/up.sql",
      checksum: "513d702723a2de955d4e79aad0e534d2c6e2cdbafe18bb95c39a5f4afcb3c5c0",
      description: "AI results: captions, tags and text read in photos, per model, with a trigram search index",
    },
    {
      id: "photos_index_032_faces",
      context: "photos",
      path: "photos-index/032_faces/up.sql",
      checksum: "4e11f68b189dda9c33c9e5c213f64d58c3fad96ee65a17d63b6246aecb84f606",
      description: "Faces with their embeddings, people, and what changed about them for syncing devices",
    },
    {
      id: "photos_index_040_camera_files",
      context: "photos",
      path: "photos-index/040_camera_files/up.sql",
      checksum: "507328dcacf3e2d7e724d01c9eb16aaff4dc8830fb0bfe9463993718cd48f443",
      description: "What was done with each file of a camera folder",
    },
    {
      id: "photos_index_041_media_jobs",
      context: "photos",
      path: "photos-index/041_media_jobs/up.sql",
      checksum: "cbd94d3f9cf8946d9434ca6383de4c7e8e82677cfc3be3a06927ab1d1f8878f4",
      description: "Videos too large to process here, waiting for a home agent",
    },
  ],
};
