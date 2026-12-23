# storage-adapters-tests: runbook

`pnpm --filter @saas/storage-adapters-tests test`.

## Run the conformance suite on a real account

The suite writes under `.pixelroll/conformance-<random>/` and removes what it wrote. Put the adapter's config in the environment, never in a file in the repository or on the command line:

```bash
export CONFORMANCE_PROVIDER=s3-compatible
read -rs CONFORMANCE_CONFIG && export CONFORMANCE_CONFIG   # paste the JSON
CONFORMANCE_SETTLE_MS=15000 pnpm --filter @saas/storage-adapters-tests test:live
```

| provider | `CONFORMANCE_CONFIG` |
|---|---|
| `s3-compatible` | `{"endpoint","bucket","region","accessKeyId","secretAccessKey","rootPath"}` |
| `google-drive` | `{"accessToken","folderId","access":"app"}` (or `"full"`), or `refresh: {"clientId","clientSecret","refreshToken"}` in place of the token |
| `dropbox` | `{"accessToken"}` for an App folder app; add `"root":"PixelRoll","access":"full"` for a Full Dropbox app |
| `onedrive` | `{"accessToken","access":"app"}` (or `"full"`) |
| `box` | `{"accessToken","folderId","access":"app"}` (or `"full"`); the folder's id is in its address on box.com |
| `pcloud` | `{"accessToken","host":"api.pcloud.com","folderId","access":"app"}` (`eapi.pcloud.com` for an account in Europe; or `"full"`) |
| `azure-blob` | `{"url","account","container","accountKey","rootPath"}`; `accountKey` is a SAS token or an account key |
| `webdav` | `{"url","username","password","rootPath"}` |
