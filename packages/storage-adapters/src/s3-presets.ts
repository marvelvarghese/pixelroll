// S3-compatible providers people connect (storage-hub design §4): where each
// one's endpoint is, so nobody has to look it up. A preset only fills in the
// endpoint and region; the adapter is the same for all of them.
// Endpoints are from each provider's own documentation, checked 2026-12-22.

export interface S3PresetVariable {
  key: string;
  label: string;
  placeholder: string;
}

export interface S3Preset {
  id: string;
  label: string;
  /** `{name}` is filled from `variables`; null when only the owner knows the endpoint. */
  endpoint: string | null;
  /** The signing region: fixed, or `{name}` from `variables`. */
  region: string;
  variables: S3PresetVariable[];
  /** Matches the preset's own hosts, to name the provider of a pasted endpoint. */
  host: string | null;
  notes: string;
}

const region = (placeholder: string): S3PresetVariable => ({ key: "region", label: "Region", placeholder });

export const S3_PRESETS: S3Preset[] = [
  {
    id: "r2",
    label: "Cloudflare R2",
    endpoint: "https://{accountId}.r2.cloudflarestorage.com",
    region: "auto",
    variables: [{ key: "accountId", label: "Cloudflare account ID", placeholder: "32 letters and digits, from the R2 page" }],
    host: "\\.r2\\.cloudflarestorage\\.com$",
    notes: "Create an R2 API token with Object Read & Write on this bucket. A bucket in the EU or FedRAMP jurisdiction has its own endpoint: paste it under Other.",
  },
  {
    id: "aws",
    label: "Amazon S3",
    endpoint: "https://s3.{region}.amazonaws.com",
    region: "{region}",
    variables: [region("us-east-1")],
    host: "\\.amazonaws\\.com(\\.cn)?$",
    notes: "Use an IAM user whose policy allows this bucket only.",
  },
  {
    id: "b2",
    label: "Backblaze B2",
    endpoint: "https://s3.{region}.backblazeb2.com",
    region: "{region}",
    variables: [region("us-west-004")],
    host: "\\.backblazeb2\\.com$",
    notes: "The region is in the endpoint on the bucket's page. Use an application key, not the master key. Deleted files stay as hidden versions unless the bucket's lifecycle keeps only the last version.",
  },
  {
    id: "wasabi",
    label: "Wasabi",
    endpoint: "https://s3.{region}.wasabisys.com",
    region: "{region}",
    variables: [region("eu-central-1")],
    host: "\\.wasabisys\\.com$",
    notes: "Wasabi charges for a minimum storage time, also for files deleted sooner.",
  },
  {
    id: "storj",
    label: "Storj",
    endpoint: "https://gateway.storjshare.io",
    region: "us-east-1",
    variables: [],
    host: "\\.storjshare\\.io$",
    notes: "Create S3 credentials for the hosted gateway.",
  },
  {
    id: "idrive-e2",
    label: "IDrive e2",
    endpoint: null,
    region: "{region}",
    variables: [region("us-east-1")],
    host: "\\.idrivee2(-\\d+)?\\.com$",
    notes: "The endpoint is your account's own: copy it from the region's page in the e2 console.",
  },
  {
    id: "hetzner",
    label: "Hetzner Object Storage",
    endpoint: "https://{region}.your-objectstorage.com",
    region: "{region}",
    variables: [region("fsn1, nbg1 or hel1")],
    host: "\\.your-objectstorage\\.com$",
    notes: "The region is the bucket's location.",
  },
  {
    id: "scaleway",
    label: "Scaleway Object Storage",
    endpoint: "https://s3.{region}.scw.cloud",
    region: "{region}",
    variables: [region("fr-par, nl-ams, pl-waw or it-mil")],
    host: "\\.scw\\.cloud$",
    notes: "Use an API key of an application limited to this bucket.",
  },
  {
    id: "gcs",
    label: "Google Cloud Storage (interoperability)",
    endpoint: "https://storage.googleapis.com",
    region: "auto",
    variables: [],
    host: "^storage\\.googleapis\\.com$",
    notes: "Use an HMAC key of a service account, from Settings → Interoperability.",
  },
  {
    id: "minio",
    label: "MinIO",
    endpoint: null,
    region: "us-east-1",
    variables: [],
    host: null,
    notes: "Your server's address, reachable from the internet over https.",
  },
  {
    id: "garage",
    label: "Garage",
    endpoint: null,
    region: "garage",
    variables: [],
    host: null,
    notes: "The region is the s3_region in garage.toml; the default is garage.",
  },
  {
    id: "ceph",
    label: "Ceph Object Gateway",
    endpoint: null,
    region: "us-east-1",
    variables: [],
    host: null,
    notes: "Your gateway's address, reachable from the internet over https.",
  },
  {
    id: "other",
    label: "Other S3-compatible",
    endpoint: null,
    region: "auto",
    variables: [],
    host: null,
    notes: "Any service that takes path-style requests signed with SigV4.",
  },
];

/** The preset whose service this endpoint belongs to; null for a server of one's own. */
export function s3PresetForEndpoint(endpoint: string): S3Preset | null {
  let host: string;
  try {
    host = new URL(endpoint).hostname;
  } catch {
    return null;
  }
  return S3_PRESETS.find((p) => p.host && new RegExp(p.host).test(host)) ?? null;
}
