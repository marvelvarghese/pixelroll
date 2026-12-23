# upload-client: runbook

## Uploads work but go through PixelRoll (`via: "pixelroll"`)

- **A bucket (S3, R2 …)** lets a web page in only when its CORS rules say so. Allow the console's origin, the method `PUT` and the header `content-type`. The CLI needs no rule.
- **Drive and OneDrive** are given the page's origin when the upload starts. An upload started from one origin and continued from another goes through PixelRoll.
- **Azure, Box, Dropbox, pCloud, WebDAV** always go through PixelRoll: they would need PixelRoll's credential.

## An upload does not end

`GET /v1/organizations/{org}/photos/uploads/{ups}` says how it stands. `checking` for some minutes is normal for a file of many gigabytes: PixelRoll reads the storage's copy to check it. Uploads end by themselves after six days.

## Checks

`pnpm --filter @saas/photos-worker-tests test upload-client` runs it against the real routers and Durable Objects, on a network that fails at random.
