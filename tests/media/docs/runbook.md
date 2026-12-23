# media-tests: runbook

`pnpm --filter @saas/media-tests test`.

## Run the corpus

```bash
cd tests/media/corpus
export CORPUS_DIR=/somewhere/with/2GB
python3 real.py fetch "$CORPUS_DIR"                       # once; a volunteers' site, so keep the files
pip install -r requirements.txt && python3 generate.py "$CORPUS_DIR"   # needs ffmpeg with libx264 and libx265
pnpm --filter @saas/media-tests corpus                    # the parsers, here
API_URL=https://… node stage.mjs                          # metadata and thumbnails on stage
```

`stage.mjs` signs in a stage test user by emailed code (stage returns codes inline), so it does not run on prod. Each run makes about 500 transformations; the account's plan has 5,000 a month before they cost anything.

## Add a file

A real one: only from a source whose licence allows it, listed by address and checksum. A made one: in `generate.py`, with what it should read as.
