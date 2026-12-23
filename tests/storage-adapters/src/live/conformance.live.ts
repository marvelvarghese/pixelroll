import { AzureBlobAdapter, type AzureConfig, BoxAdapter, type BoxConfig, DriveAdapter, DropboxAdapter, OneDriveAdapter, S3Adapter, WebDavAdapter, type DriveConfig, type DropboxConfig, type OneDriveConfig, PCloudAdapter, type PCloudConfig, type S3Config, type StorageAdapter, type WebDavConfig } from "@saas/storage-adapters";
import { conformanceChecks } from "@saas/storage-adapters/conformance";

// The conformance suite against a real server or account. The storage
// conformance workflow runs it on local servers; run it by hand on a real
// account (docs/runbook.md). It fails when it is not configured, so a lane
// cannot pass without having tested anything.
//
//   CONFORMANCE_PROVIDER  a manifest id
//   CONFORMANCE_CONFIG    the adapter's config, as JSON (holds credentials: never commit or print it)
//   CONFORMANCE_DENIED    JSON merged over it for a credential that must be refused (optional)
//   CONFORMANCE_SETTLE_MS how long listings may lag writes (optional)

const env = (name: string): string => {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set; see docs/runbook.md`);
  return v;
};

function build(provider: string, config: unknown): StorageAdapter {
  switch (provider) {
    case "s3-compatible":
      return new S3Adapter(config as S3Config);
    case "google-drive":
      return new DriveAdapter(config as DriveConfig);
    case "dropbox":
      return new DropboxAdapter(config as DropboxConfig);
    case "azure-blob":
      return new AzureBlobAdapter(config as AzureConfig);
    case "box":
      return new BoxAdapter(config as BoxConfig);
    case "pcloud":
      return new PCloudAdapter(config as PCloudConfig);
    case "onedrive":
      return new OneDriveAdapter(config as OneDriveConfig);
    case "webdav":
      return new WebDavAdapter(config as WebDavConfig);
    default:
      throw new Error(`no adapter for ${provider}`);
  }
}

const provider = env("CONFORMANCE_PROVIDER");
const config = JSON.parse(env("CONFORMANCE_CONFIG")) as Record<string, unknown>;
const denied = process.env.CONFORMANCE_DENIED ? build(provider, { ...config, ...(JSON.parse(process.env.CONFORMANCE_DENIED) as object) }) : undefined;

describe(`${provider}, live`, () => {
  const checks = conformanceChecks(build(provider, config), { settleMs: Number(process.env.CONFORMANCE_SETTLE_MS ?? 0), ...(denied ? { denied } : {}) });
  it.each(checks.map((c) => [c.name, c] as const))("%s", (_n, c) => c.run());
});
