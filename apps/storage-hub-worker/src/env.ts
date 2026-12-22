// storage-hub-worker bindings (design §0, §1.3). PX2 adds the control shard,
// PX3 the PoolLedger Durable Object.
export interface Env {
  ENVIRONMENT: string;
  // PX1 spike connections, set as worker secrets on stage only. In the
  // product, connections come from integrations custody (PX-12); these exist
  // so the spike can measure real providers before that lands.
  SPIKE_S3_ENDPOINT?: string;
  SPIKE_S3_BUCKET?: string;
  SPIKE_S3_REGION?: string;
  SPIKE_S3_ACCESS_KEY_ID?: string;
  SPIKE_S3_SECRET_ACCESS_KEY?: string;
  SPIKE_DRIVE_CLIENT_ID?: string;
  SPIKE_DRIVE_CLIENT_SECRET?: string;
  SPIKE_DRIVE_REFRESH_TOKEN?: string;
  SPIKE_DRIVE_FOLDER_ID?: string;
}
