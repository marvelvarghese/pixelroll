---
title: Storage hub and photos research
source: claude.ai artifact 93903c57-d14c-4de6-affc-801f91cee3f9 (https://claude.ai/artifact/KDs16TiRA2WcQmTYYs71DJ)
captured: 2026-12-21
note: Converted from the HTML artifact. The architecture diagram is omitted. The research assumed Supabase Postgres + pgvector; the cirrus baseline adapts this to D1 + Vectorize (see the design doc).
---




Research · 21 Dec 2026 · revised: open source, no billing, multi-cloud placement · Immich v4.0.0

# An open-source photos service that spreads every image across many clouds and shows it in one place

People connect the storage they already have: their own R2 or S3, Google Drive, Dropbox, OneDrive, WebDAV and home servers. Policies then place, copy and verify each photo across those services, so no single provider holds the only copy, and everything appears in one timeline. The server is a Workers rewrite of Immich that keeps its API, so the official Immich app works with it. The project stores no files itself, has no billing, and is AGPL-3.0 like Immich.


**The core is a placement engine:** copy counts and spread rules per library, placement that fills each service's free space, verification against each provider's own checksums, automatic repair, and moving data off a service you remove. Erasure coding and client-side encryption are opt-in.

**AI is pluggable:** smart search, OCR, captions and faces turn on only when someone connects a model in Integrations. That can be an Immich ML server at home, Workers AI, Ollama, OpenAI, Anthropic and others. **Remaining gaps:** no video processing over 100 MB, the Worker upload body limit, and an agent for SFTP or home servers.





[Distribution and backup](#distribute)[Connections, pools, algorithms](#pools)[AI as integrations](#ai)[ML server](#ml)[Large uploads](#uploads)[What replaces what](#replace)[Hard gaps](#gaps)[Phone app](#app)[No storage](#nostore)[Storage hub](#hub)[Connectors](#connectors)[Open source](#license)[Fit with orun-cloud](#fit)[Plan](#plan)[Decisions](#decisions)[Sources](#sources)



## Each library has a placement policy: how many copies, where, and how they are checked

Immich already identifies every asset by checksum, so the index can treat a photo as one thing with many copies (replicas) on different services. The policy says where copies should be; background Workflows make it true and keep it true.

1.  **Copies**

    **Replication with spread rules.** For example "2 copies on different providers", or 3-2-1: three copies, on two kinds of service, one of them off-cloud on a home NAS. Uploads finish once the first copy is safe; the others follow as jobs, with a "1 of 2 copies" badge until done.

2.  **Placement**

    **Rules by type, age and size.** Thumbnails go to the fastest service (the user's own R2); originals to the cheapest or largest; RAW files only to the NAS; video to whichever has room. Rules are ordered and readable, like mail filters.

3.  **Capacity**

    **Fill free space across services.** Drive, OneDrive and Dropbox report quota through their APIs, so placement can pool the free tiers of several accounts. S3 has no quota API, so the user sets a cap. A service near full stops getting new copies and raises a warning.

4.  **Verify**

    **Check copies without downloading them.** Each provider exposes its own checksum: Drive `md5Checksum`, Dropbox `content_hash`, OneDrive `quickXorHash`, S3 ETag (single-part only) or a stored SHA-256. A scrub Workflow compares these with the index on a schedule and samples full reads now and then.

5.  **Repair**

    **Bring copies back to policy.** A missing or wrong copy is re-made from a good one. A service that is removed, or whose token is revoked, is drained: its copies are rebuilt elsewhere before it is dropped from the index.

6.  **Protect**

    **Deletes are slow, on purpose.** Deletes go to a trash folder on each service with a retention period. S3 and R2 Object Lock can make one copy immutable against ransomware or a stolen token. Optional client-side encryption (keys held by the user) means a provider sees only ciphertext.

7.  **Erasure**

    **Opt-in erasure coding.** Reed–Solomon, for example 4+2: a file is cut into 6 shards on 6 services, any 4 rebuild it, and it costs 1.5× the space instead of 2–3× for copies. Shards are not readable in the provider's own app, so this suits cold archives, not everyday libraries.



| Mechanism                     | Space used | Survives                                 | File readable in provider's app |
|-------------------------------|------------|------------------------------------------|---------------------------------|
| Single copy                   | 1×         | Nothing                                  | Yes                             |
| 2 copies, different providers | 2×         | Loss of 1 provider                       | Yes                             |
| 3-2-1 (incl. home NAS)        | 3×         | 2 providers, or the whole cloud side     | Yes                             |
| Erasure 4+2 over 6 providers  | 1.5×       | Loss of any 2                            | No                              |
| Any of the above + encryption | Same       | Same, plus a provider reading your files | No                              |


### Access in one place

The index knows every copy of every photo. Reads pick the healthiest, fastest copy (the user's own R2 first, then by measured latency) and fall back to the next if one fails, so the timeline keeps working while a provider is down. Search, albums and sharing work over everything at once, whichever service holds the files.





## Connections, pools and placement: six adapters cover most storage, and one hashing rule decides where each copy goes

### Which connections we provide

An adapter is code for one API; a connection is one account on it. Six adapters at launch reach most storage people already have, because one S3 adapter serves every S3-compatible service.


| Wave         | Adapter                                   | Services it reaches                                                                                                                                    | Modes                    |
|--------------|-------------------------------------------|--------------------------------------------------------------------------------------------------------------------------------------------------------|--------------------------|
| Launch       | S3-compatible                             | Their own R2, AWS S3, Backblaze B2, Wasabi, Storj, iDrive e2, Hetzner, Scaleway, MinIO, Garage, Ceph; Google Cloud Storage through its S3-interop mode | read, write, Object Lock |
| Launch       | Google Drive                              | Personal and Workspace accounts, any number                                                                                                            | read, write              |
| Launch       | Dropbox                                   | Basic, Plus, Business                                                                                                                                  | read, write              |
| Launch       | OneDrive                                  | Personal and Business (SharePoint sites later)                                                                                                         | read, write              |
| Launch       | WebDAV                                    | Nextcloud, ownCloud, Synology and QNAP WebDAV, Koofr, other WebDAV hosts                                                                               | read, write              |
| Launch       | Immich server                             | An existing Immich install                                                                                                                             | import                   |
| Second       | Home agent                                | SFTP, SMB, local disks and NAS folders, via a small outbound agent                                                                                     | read, write              |
| Second       | Box, pCloud, Azure Blob                   | Each a native API                                                                                                                                      | read, write              |
| Import only  | Google Photos, Takeout                    | Picker API sessions and Takeout ZIPs                                                                                                                   | import                   |
| Not possible | iCloud Drive, Amazon Photos, Proton Drive | No public API that a server can use                                                                                                                    | none                     |


**How many connections:** no fixed product limit. An instance sets caps, because each connection costs indexing, scrub and token-refresh work. Proposed defaults are 50 connections per user and 20 per pool, both raisable by the instance owner.

### The model: connection → pool → policy → library

1.  **Connection**

    One account and a root folder. Its fields:
    - **Mode:** read-write, read-only or append-only.
    - **Cap:** how much of the account to use.
    - **Priority:** 1 to 9, set by the user.
    - **Failure domain:** the provider, plus the account and a location label such as "home" or "EU".
    - **Tier:** hot, warm or cold.
    - **Health score:** measured by us.

2.  **Pool**

    A named group of connections that is treated as one store, with a placement strategy. Examples: "Google pool" holds five Google accounts; "Own cloud" holds R2 and B2; "Home" holds the NAS.

3.  **Policy**

    An ordered list of rules. Each rule matches assets by type, size, age, album, user or favourite, and says how many copies go into which pools, spread by account, provider or location. It can also choose erasure coding and encryption.

4.  **Library**

    What a person sees. A library has one policy, and its timeline covers every copy in every pool.


<!-- -->

    policy: family-default
    rules:
      - match: { kind: thumbnail }
        copies: [ { pool: own-cloud, count: 1 }, { pool: google, count: 1 } ]
      - match: { kind: raw }
        copies: [ { pool: home, count: 1 }, { pool: own-cloud, count: 1 } ]
      - match: { favourite: true }
        copies: [ { pool: own-cloud, count: 1 }, { pool: google, count: 1 }, { pool: home, count: 1 } ]
        lock: { pool: own-cloud, days: 365 }      # S3/R2 Object Lock
      - match: { any: true }                       # everything else
        copies: [ { pool: google, count: 1 }, { pool: own-cloud, count: 1 } ]
        spread: provider                           # never two copies on one provider

An illustrative policy file, not a settled format. The console would edit the same rules as a form.

### Where a new copy goes: filter, rank, reserve

1.  **Filter**

    From the pool's connections, keep those that are:
    - writable;
    - not tripped (circuit breaker closed);
    - below their high-water mark (90% of cap, proposed) once this file's size is added;
    - outside the failure domains of copies this asset already has, as the rule's `spread` requires.

2.  **Rank**

    Order the survivors with the pool's strategy (next table). The default is **weighted rendezvous hashing**: every candidate scores `w / −ln(h)`, where `h = hash(asset checksum, connection id)` mapped into (0,1) and `w` is the connection's free space times a factor for its priority and health. The top score wins.

3.  **Reserve**

    The pool's Durable Object (a `PoolLedger`, one per pool) reserves the bytes atomically. Provider quota readings lag by minutes, so concurrent uploads must not all pick the same nearly-full account. The reservation becomes "used" when the write commits, and is released if the write fails.

4.  **Spill**

    If the write fails or the reservation is refused, take the next-ranked candidate. If none is left, the asset is stored with fewer copies than its policy, marked "under-replicated", and queued for repair with a visible reason.



| Strategy                      | How it picks                                                 | Good for                                                                                                                                         | Cost                      |
|-------------------------------|--------------------------------------------------------------|--------------------------------------------------------------------------------------------------------------------------------------------------|---------------------------|
| Weighted rendezvous (default) | Highest `w / −ln(hash)`                                      | Stable placement without a lookup table. Adding a connection moves only about its fair share of new writes. Any Worker computes the same answer. | One hash per candidate    |
| Priority fill                 | Lowest priority number that is below its high-water mark     | Filling free accounts one at a time, keeping a paid account as overflow                                                                          | Sorted list               |
| Balance                       | Highest free fraction                                        | Keeping accounts evenly full                                                                                                                     | Needs fresh quota numbers |
| Two random choices            | Two weighted random picks; keep the one with more free space | Many concurrent uploads without herding onto one account                                                                                         | Two lookups               |
| Latency first                 | Lowest measured write latency                                | Hot data such as thumbnails                                                                                                                      | Needs latency stats       |


**Erasure-coded rules** use the same ranking to place k+m shards: take the top k+m candidates, with no two in one failure domain.

### Priorities: reads, repairs and the transfer queue



<span class="tag">Reads</span>

### Fastest healthy copy, with a hedge

Rank an asset's copies by measured latency (moving average per connection), rate-limit headroom, health and the user's priority. Read from the best. If it has not answered by that connection's 95th-percentile latency, also ask the second-best and use whichever answers first. Thumbnails always try the hot tier first.



<span class="tag">Repair</span>

### Most at risk first

The repair queue is ordered by:

1.  missing copies (required minus healthy);
2.  favourites and originals before thumbnails, which can be regenerated;
3.  oldest first.

An asset down to its last copy jumps the queue, and the health page counts these.



<span class="tag">Fairness</span>

### Token bucket per connection

Each connection gets a token bucket for API calls and a cap on parallel transfers. A 429 or 503 halves its rate; each success adds back a little (additive increase, multiplicative decrease). Uploads come first, then repair, then rebalance and scrub, so background work never slows a phone backup.



<span class="tag">Health</span>

### A circuit breaker per connection

After repeated errors (or one auth failure) a connection is tripped: no new writes, and reads go to other copies. It is probed again after a back-off. Health is a score from success rate, latency, token validity and the last scrub result, shown on the connections page.



<span class="tag">Rebalance</span>

### Move data only when asked or needed

Adding a connection changes only where new writes go; nothing moves by default. Data moves only when an account passes its high-water mark, when the user presses Rebalance, or during a drain. Moves run as low-priority jobs, smallest-risk first, and each one copies, verifies, then deletes.



<span class="tag">Scrub</span>

### Verify a little every day

Proposed defaults:

- compare provider checksums for every copy weekly (metadata calls only);
- fully read a random 0.5% of copies each day;
- re-scan an account straight away after a token is restored.

Mismatches go to the repair queue.



### Pool caveats



<span class="tag">Spread rules</span>

### Two Google accounts are not two providers

Copies on two accounts survive losing one account, but not a Google-wide outage or policy change. That is why `spread: provider` is the default for originals.



<span class="tag">Free tiers</span>

### Free space is smaller than it looks

A free Google account's 15 GB is shared with its Gmail and Photos. Dropbox Basic and OneDrive free are a few GB (2 GB and 5 GB from general knowledge, not checked). Pools always use the free space the provider reports.



<span class="tag">Terms</span>

### Check provider terms

Making extra accounts only for free storage may break some providers' terms; this was not checked. Pooling accounts people already own is the safe framing.







## Every AI feature is off until someone connects a model; then it turns on for that library

The server ships with no AI built in. Smart search, text in photos (OCR), captions and tags, faces and "ask your photos" are each a **feature** that needs a model **task**. An admin adds an AI connection on the console's Integrations page, the same way storage is added, and each feature whose tasks that connection can do switches on. With no AI connected, the photos server still does everything else, and it reports those features as off to the Immich app, so the app hides them.

### orun-cloud already has the slot for this

`apps/integrations-worker/src/providers/manifests/` already has an `ai-provider` category with live manifests: Anthropic, OpenAI, OpenRouter, Hugging Face, RunPod and Vast.ai. All of them connect with a pasted key and allow several connections. The change is to add an `ai` capability to the manifest that lists which tasks a connection can run (`embed-image`, `embed-text`, `caption`, `ocr`, `faces`, `chat`), plus three new manifests: Workers AI, an Immich ML server, and any OpenAI-compatible endpoint.


| Feature           | Tasks it needs                                                             | Turns on when connected                                                         |
|-------------------|----------------------------------------------------------------------------|---------------------------------------------------------------------------------|
| Smart search      | `embed-image` + `embed-text` in one space, **or** `caption` + `embed-text` | A multimodal embedding model, or any vision model plus any text-embedding model |
| Text in photos    | `ocr`                                                                      | An OCR model or any vision model                                                |
| Captions and tags | `caption`                                                                  | Any vision model                                                                |
| Faces and people  | `faces` (detect + embed)                                                   | An Immich ML server, or an endpoint that runs a face model                      |
| Ask your photos   | `chat` with tools, on top of smart search                                  | Any chat model plus smart search                                                |


### Providers and what they can run


| Provider                                                      | Connect                                                | Tasks                                                             | Notes                                                                                                                                                                                  |
|---------------------------------------------------------------|--------------------------------------------------------|-------------------------------------------------------------------|----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| Immich ML server (self-hosted)                                | URL, reachable over HTTPS or through the home agent    | embed-image, embed-text (CLIP), faces, ocr                        | Immich's own machine-learning service, run at home on a PC or GPU. It gives full Immich parity, faces included, and photos never leave the user's machines. This closes the faces gap. |
| Cloudflare Workers AI                                         | The user's Cloudflare connection, which already exists | embed-image + embed-text (`embeddinggemma-2`), caption, ocr, chat | The simplest choice for a Cloudflare install. No face model was found.                                                                                                                 |
| OpenAI-compatible endpoint (Ollama, vLLM, LM Studio, LocalAI) | Base URL + optional key                                | Whatever its models do: usually caption, ocr, chat, embed-text    | One adapter for most self-hosted models.                                                                                                                                               |
| OpenAI                                                        | API key (manifest exists)                              | caption, ocr, chat, embed-text                                    | No image embeddings from memory, so smart search uses caption-then-embed.                                                                                                              |
| Anthropic                                                     | API key (manifest exists)                              | caption, ocr, chat                                                | No embeddings; pair it with an embedding provider.                                                                                                                                     |
| OpenRouter                                                    | API key (manifest exists)                              | caption, ocr, chat                                                | Many vision models behind one key.                                                                                                                                                     |
| Hugging Face, RunPod, Vast.ai                                 | Manifests exist                                        | Depends on the deployed model (CLIP, SigLIP, face models)         | A way to run Immich's own models on rented GPUs.                                                                                                                                       |
| Google Gemini / Vertex, Voyage, Jina                          | API key (new manifests)                                | Multimodal embeddings, caption, ocr                               | Capabilities from general knowledge, not checked this session.                                                                                                                         |


### How the AI features stay pluggable



<span class="tag">Routing</span>

### Each task picks a connection

Per library, each task has an ordered list of AI connections, such as "faces: home ML server; captions: Workers AI, then OpenRouter". A job tries them in order. The same token bucket, circuit breaker and back-off used for storage connections apply here.



<span class="tag">Vectors</span>

### Every vector remembers its model

Vectors from different models cannot be compared. Embeddings go in one table keyed by (asset, model id), with a pgvector index per model. Switching models starts a background re-index, and search keeps using the old model's vectors until the new one covers the library.



<span class="tag">Privacy</span>

### Opt in per library

Sending photos to a cloud model is a choice per library, shown with the provider's name, such as "Captions use OpenRouter: thumbnails are sent to it". We send thumbnails, never originals. A library can be limited to self-hosted models only.



<span class="tag">Cost</span>

### The user's keys, the user's bill

The project has no billing, so the AI runs on the user's own keys or hardware. Jobs are batched through Queues, there is a per-connection monthly cap on calls, and a library can process new photos only or backfill its whole history.



<span class="tag">Results</span>

### Results are data, kept with their source

Captions, tags, OCR text and face clusters are stored with the model that made them and when. A user can delete one model's results, and re-run a library with a better model later.



<span class="tag">App</span>

### The Immich app follows the switches

The server reports which features are on, so the official app shows smart search, people and OCR search only when a model backs them. Checking exactly which feature flags the pinned app major reads belongs in the Phase 0 spike.







## The ML server can be any of six kinds of integration, from a home PC to a rented GPU

Immich's own machine-learning service is a small HTTP server: `GET /ping` for health and `POST /predict` (multipart: an image plus the tasks to run) for CLIP, faces and OCR. The Immich docs warn it has **no security of its own**, so every integration below puts authentication in front of it. We send it preview images (about 1440 px), never originals, so bandwidth stays small.


| Integration                          | How it connects                                                                                                                                                                    | Tasks                                               | Best for                                                                       |
|--------------------------------------|------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|-----------------------------------------------------|--------------------------------------------------------------------------------|
| Home ML server via Cloudflare Tunnel | The user runs Immich's ML container and `cloudflared`. The tunnel's hostname is protected by a Cloudflare Access service token, and we send the token's two headers on every call. | CLIP, faces, OCR                                    | The default for self-hosters: private, free, no open ports                     |
| Home ML server via our agent         | The same home agent that serves SFTP and NAS storage also proxies `/predict` over its outbound connection.                                                                         | CLIP, faces, OCR, plus ffmpeg transcode (see below) | People who will run one small agent and nothing else                           |
| ML server on a public URL            | URL plus basic auth or a bearer token, through the user's reverse proxy (Caddy, Nginx, Traefik).                                                                                   | CLIP, faces, OCR                                    | A VPS or a server already exposed                                              |
| Rented GPU, serverless               | RunPod, Vast.ai or Hugging Face Inference Endpoints (manifests already exist) running the Immich ML image. Also Modal, a new manifest. Endpoint URL plus provider key.             | CLIP, faces, OCR                                    | Backfilling a big library in hours, paid per second, then scaled to zero       |
| Model APIs                           | Workers AI, OpenAI, Anthropic, OpenRouter, Gemini, Voyage, Jina, or any OpenAI-compatible URL (Ollama, vLLM).                                                                      | Search, captions, OCR; no faces                     | No hardware at all                                                             |
| In the browser                       | Our web app runs a small CLIP model with ONNX Runtime Web while it is open and uploads the vectors.                                                                                | CLIP (small)                                        | Zero-setup search for people with no server and no keys; slow on big libraries |




<span class="tag">Connect flow</span>

### Probe before enabling

On connect we call `/ping`, then run `/predict` on a bundled test image for each task, and enable only the tasks that answer. The model names (for example a CLIP variant or `buffalo_l`) are part of the connection, because Immich's ML server downloads whichever model a request names.



<span class="tag">Several at once</span>

### Failover and split work

A library can list a home server first and a rented GPU as fallback, the same ordered routing as storage. Immich itself supports several ML URLs and falls back between them. Vectors from the same model name are interchangeable, so a fallback does not force a re-index.



<span class="tag">Not in the request path</span>

### A sleeping PC is fine

ML jobs run from Queues. If the home server is off, jobs wait with a "waiting for ML server" state, and the timeline and uploads keep working. Only the search query (embedding the typed text) needs a live model, and a model API can serve that as a cheap fallback, if it is the same model.







## The 100 MB limit: send big files around the Worker, or in chunks through it

Cloudflare caps a single request body by the account's plan: 100 MB on Free and Pro, 200 MB on Business, and on Enterprise a default that can now be raised to 5 GB self-serve (changelog, Sep 2026). A request over the cap gets a 413 before our Worker runs. Memory is not the problem: a Worker streams the body to the provider without holding it. Only the size of one request is.

1.  **1**

    **Direct to storage, for every client we write.** The Worker only signs; bytes go straight from the device to the user's storage and never touch Cloudflare's proxy. This fits the "we store nothing" design best.
    - **S3 and R2:** presigned multipart uploads (parts of 5 MB to 5 GB).
    - **OneDrive:** a Graph upload session, whose `uploadUrl` is pre-authenticated, so the client sends no token.
    - **Google Drive:** a resumable session URI. Google's Storage and Photos docs show these working without a token; check the Drive page itself.

2.  **2**

    **Chunked through the Worker, when the provider needs our token.** Dropbox upload sessions, WebDAV and the home agent need a credential the client must not see. The client sends 50 MB chunks, each under the cap. The Worker appends each one to the provider's session and records progress in a Durable Object, so an interrupted upload resumes from the last chunk.

3.  **3**

    **A resumable upload API on our server.** We implement the IETF resumable-upload draft (RUFH), the protocol Immich's own PR \#22385 adopted, plus the chunked API proposed in PR \#31685. If either lands upstream, the official app gains chunking and our server already speaks it. Neither PR's merge status was checked this session.

4.  **4**

    **Help upstream.** Every Immich user behind a Cloudflare Tunnel hits the same 100 MB wall (issue \#21316, discussions \#13573 and \#26378), so chunked upload is wanted upstream. Contributing to those PRs is the cleanest fix for the official app.

5.  **5**

    **Until then, a side door for big videos in the official app.** When our server answers 413 for an oversized file, the person can turn on their provider's own camera upload (OneDrive, Dropbox, Nextcloud) for videos. The hub sees the new file in that connected folder, matches it by checksum to the asset the app tried to send, and the placement engine copies it as usual. Otherwise, a fork of the AGPL app with chunking.




<span class="tag">Downloads</span>

### The cap is on requests, not responses

Playing or downloading a large original is not affected by the cap: it streams through the Worker with HTTP range requests. Where the provider gives a short-lived signed link (S3/R2 presign, OneDrive download URL, Dropbox temporary link), we redirect to it instead.



<span class="tag">Processing</span>

### Big videos need a compute integration

Media Transformations stops at 100 MB of input. Thumbnails and transcodes of larger videos go to the same kinds of integration as ML: the home agent runs ffmpeg locally (`transcode` task), or a rented GPU job. If none is connected, the video plays as its original and gets an icon thumbnail.



<span class="tag">Integrity</span>

### Checksums across chunks

The client sends the file's SHA-1 up front, as Immich's app already does for de-duplication. After the last chunk the server checks it against the provider's own hash (or a hash computed while streaming) before the asset is committed and placement starts.







## Every native part of Immich has a Cloudflare replacement, except faces

Immich's server is NestJS on Node with ffmpeg, libvips, exiftool, BullMQ on Valkey, a Python ML service and a VectorChord Postgres on a local disk. The rewrite keeps its data model and API, and swaps the runtime piece by piece.


| Immich part                              | On Workers                                                                                                                                                 | Fit                                       | Notes                                                                                                                                                                                     |
|------------------------------------------|------------------------------------------------------------------------------------------------------------------------------------------------------------|-------------------------------------------|-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| NestJS API + Kysely                      | Hono (or plain fetch) Workers; Kysely or Drizzle over Hyperdrive                                                                                           | <span class="fit g">Good</span>           | Kysely runs on Workers, so query code ports closely. Generate route types from Immich's OpenAPI spec.                                                                                     |
| BullMQ on Valkey, microservices worker   | Cloudflare Queues for fan-out jobs; Workflows for multi-step asset pipelines                                                                               | <span class="fit g">Good</span>           | One Workflow per uploaded asset: metadata → thumbnails → embedding → done, with retries and visible state.                                                                                |
| Local filesystem + storage template      | The tenant's home-library connection, through the hub adapter; the template becomes a folder pattern there (`Photos/{yyyy}/{MM}/…`)                        | <span class="fit m">Provider-bound</span> | Reads and writes are provider API calls with their own latency and rate limits. Derived files go in a hidden folder beside the originals (`.photos/thumbs/…`).                            |
| exiftool                                 | A JS EXIF/XMP parser (for example exifr) on a ranged read of the file's head from the customer's storage                                                   | <span class="fit m">Partial</span>        | Covers JPEG, HEIC, PNG and most RAW tags. Video metadata (QuickTime atoms) needs its own small parser. It also removes the class of exiftool RCE bugs Immich just patched.                |
| sharp / libvips thumbnails               | Images binding transforms the streamed original; the result is written back to the customer's storage and cached at the edge                               | <span class="fit g">Good</span>           | Current docs list HEIC as an input format, with dimension limits. RAW files: use the embedded preview JPEG pulled out by the EXIF parser.                                                 |
| ffmpeg transcode + video thumbnails      | Media Transformations binding on the streamed original (frame and short clip)                                                                              | <span class="fit r">Gap</span>            | Inputs must be under 100 MB and ideally H.264 MP4. Larger or HEVC clips: play the original with range requests. Stream would mean storing video on our side, which this design rules out. |
| CLIP smart search                        | Any connected AI model with image and text embeddings (Immich ML server, Workers AI `embeddinggemma-2`, others), or caption-then-embed; stored in pgvector | <span class="fit g">Pluggable</span>      | No CLIP on Workers AI was found. Search quality must be checked against Immich's. The repo's `semantic-image-search` baseline is a working precedent.                                     |
| Facial recognition (buffalo models)      | A connected Immich ML server or GPU endpoint; none on Workers AI                                                                                           | <span class="fit m">Needs a model</span>  | Options: ship without faces at first; detect and embed faces on the phone or in the browser and upload vectors; or call an outside GPU API. Phones doing it is the most private.          |
| OCR                                      | Any connected OCR or vision model                                                                                                                          | <span class="fit g">Pluggable</span>      | Slower and costlier per image than a dedicated OCR model. Run it as a low-priority queue.                                                                                                 |
| Postgres + VectorChord, one per instance | One Supabase Postgres, `tenant_id` on every table, row-level security, pgvector (`DB_VECTOR_EXTENSION=pgvector` is already supported upstream)             | <span class="fit g">Good</span>           | This is where the rewrite beats running Immich: one database, true multi-tenancy, scale to zero.                                                                                          |






## Four gaps decide how close to Immich this can get



<span class="tag">Uploads</span>

### Worker request body limit

100 MB per request on Free and Pro. Our own clients upload directly to storage or in chunks. The official app needs upstream chunked uploads, a fork, or the camera-upload side door. See [Large uploads](#uploads).



<span class="tag">Video</span>

### No ffmpeg

Thumbnails and previews for clips under 100 MB come from Media Transformations. Bigger or HEVC clips play as originals where the device can decode them; Stream is ruled out because it stores video on our side.



<span class="tag">Faces</span>

### Faces need a connected model

Workers AI has no face model, so faces turn on only when someone connects an Immich ML server, which can run on a home PC, or a GPU endpoint. Clustering (DBSCAN over the vectors) runs in a Workflow.



<span class="tag">Compatibility</span>

### Chasing a fast API

Immich shipped majors in Oct 2025, 2026 and Dec 2026, and the app also uses newer sync endpoints. Pin one app major. Run Immich's own e2e API tests against our server in CI, and treat each Immich major as a planned upgrade.







## Storing nothing changes four things in the design



<span class="tag">Data path</span>

### Files pass through, never rest

Uploads stream from the phone through a Worker into the provider: S3 multipart, Drive resumable upload, Dropbox upload sessions, Graph upload sessions. Where the provider allows it (S3 and R2 presigned URLs, Graph upload URLs), our web app and CLI upload directly and skip Workers.



<span class="tag">Thumbnails</span>

### Written to their storage, cached at the edge

Each asset gets a thumbnail and preview written into `.photos/` in the home library, then served through the Workers Cache API. A cache is not storage: it expires, and a miss refetches from the customer. The mobile app keeps its own thumbnail cache too.



<span class="tag">What we keep</span>

### Only the index

Postgres holds asset rows (path, hash, size, dates, EXIF fields), albums, sharing, and search and face vectors. All of it can be rebuilt by rescanning the customer's storage, so leaving means taking their files and nothing is locked in.



<span class="tag">Reliability</span>

### A broken connection takes the library offline

Expired tokens, revoked access or a full Drive stop uploads. The hub shows each connection's health, the app shows "library unavailable: reconnect Google Drive", and pending uploads queue on the phone. Each service's quota is the only limit. With two or more copies, one broken connection no longer takes photos offline: reads fall back to another copy.







## People keep the Immich app on their phone and point it at our URL

To the official app our service looks like any self-hosted Immich server: a virtual one per tenant, with no machine to run. The files land in the storage the person connected.

1.  **1**

    **Connect storage on the web.** Sign up, connect Google Drive, Dropbox, OneDrive, their own S3 or R2, or a home server, and pick one as the home library.

2.  **2**

    **Get a server URL.** For example `https://acme.photos.example.com`: one hostname per tenant, routed by the Worker. The URL is a placeholder; the domain is ours to choose.

3.  **3**

    **Open the Immich app, enter that URL, sign in.** Either email and password, or "Login with OAuth" through Lumen identity, using the app's `app.immich:///oauth-callback` redirect.

4.  **4**

    **Back up as usual.** Timeline, albums, sharing and search work through the same API. Uploads go through the Worker into their storage.


One app, many servers: the app also keeps working with a real Immich server, and a person can move from one to the other by changing the URL. People with an existing Immich server can connect it so we copy their library into their chosen storage. Limits: the app version must match the Immich major we support; long videos may hit the upload limit; features we have not built yet (faces at first) show empty in the app. Using the official app is fine, but we cannot call our service Immich.





## The hub: connect once, then browse, search, copy and back up across every cloud

With rclone gone, the hub is our own code: one TypeScript adapter per provider behind a small interface (`list`, `stat`, `read(range)`, `write`, `delete`, `changes(cursor)`). Photos is the first app that reads through it.

1.  **Connect**

    **One catalog, one connect flow.** Each provider is an `IntegrationManifest` in the Integration Registry. Tokens and keys stay in `integrations-worker` custody, and adapters get short-lived credentials from its broker.

2.  **Index**

    **One file catalog across clouds.** A Postgres table (tenant, connection, path, size, mtime, hash, mime) is filled by scans and kept fresh by change feeds: Drive changes, Dropbox cursors, Graph delta, S3 event notifications. That gives cross-cloud search, duplicates by hash, and "where is this file".

3.  **Move**

    **Transfers as Workflows.** Copy and backup jobs stream in parts (ranged read, multipart write), so no file has to fit in a Worker's memory. Each step shows running, failed or stalled with a reason and a retry.

4.  **Photos**

    **Writable and read-only connections.** Uploads land on the services the placement policy chooses, and thumbnails go to the fastest one. Any other connection can be added read-only: its images are indexed, with thumbnails written to the home library, while originals stay where they are.






## Any writable connection can be the home library; Google Photos cannot


| Connector                                      | Adapter on Workers                                                                                                                  | As home library                         | Watch out for                                                                                                                                                                                                                                                                                                                                          |
|------------------------------------------------|-------------------------------------------------------------------------------------------------------------------------------------|-----------------------------------------|--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| The customer's own Cloudflare R2               | S3 API with their access key (or their Cloudflare connection, which already exists in `integrations-worker`)                        | <span class="fit g">Best</span>         | Presigned URLs let the web app and our CLI upload and download directly, skipping Workers. No egress fees for the customer.                                                                                                                                                                                                                            |
| S3-compatible (AWS, B2, Wasabi, MinIO, Garage) | Signed fetch (aws4fetch), endpoint per connection                                                                                   | <span class="fit g">Good</span>         | A self-hosted endpoint must be reachable from Cloudflare, either public or behind a Cloudflare Tunnel.                                                                                                                                                                                                                                                 |
| Google Drive                                   | Drive v3 REST + changes feed                                                                                                        | <span class="fit g">Good</span>         | As home library, `drive.file` is enough because the app creates the files, so no audit is needed. Originals must be proxied (downloads need an auth header). Mind the per-user API quotas when scrolling. Reading the whole Drive is `drive.readonly`, a restricted scope that needs an annual CASA assessment if the data passes through our servers. |
| Google Photos                                  | Picker API session, then copy into the home library                                                                                 | <span class="fit r">No</span>           | Since 31 Mar 2025 the Library API only reads media the app created. Takeout ZIPs are the other path.                                                                                                                                                                                                                                                   |
| Dropbox                                        | Dropbox HTTP API + list_folder cursors                                                                                              | <span class="fit g">Good</span>         | Production approval is needed before many users can connect (not re-checked this session).                                                                                                                                                                                                                                                             |
| OneDrive / SharePoint                          | Microsoft Graph + delta queries; short-lived pre-signed download URLs                                                               | <span class="fit g">Good</span>         | Multi-tenant Entra app. Work tenants may need admin consent (not re-checked).                                                                                                                                                                                                                                                                          |
| WebDAV, Nextcloud                              | fetch with PROPFIND and Range                                                                                                       | <span class="fit m">Possible</span>     | No change feed: scan on a schedule, comparing ETags.                                                                                                                                                                                                                                                                                                   |
| SFTP, SMB, home NAS                            | A small dial-home agent on the user's network that exposes the hub adapter interface over an outbound connection, like the orun box | <span class="fit m">If always on</span> | Workers can open TCP sockets, but SSH or SMB in a Worker is a large, risky build. The agent also solves servers behind NAT.                                                                                                                                                                                                                            |
| An existing Immich server                      | Its REST API with a scoped API key                                                                                                  | <span class="fit r">Migrate</span>      | The best on-ramp for current Immich users: copy assets into their chosen home library, plus albums and metadata, then point the app at the new URL.                                                                                                                                                                                                    |






## Open source settles the license question: port Immich's code, publish under AGPL-3.0



<span class="tag">License</span>

### AGPL-3.0, same as Immich

Translating Immich's server code is now the fast path rather than a risk. Keep upstream copyright notices, say which files came from Immich, and publish the whole server. Anyone who hosts it for others must offer their changes too (§13).



<span class="tag">Name</span>

### Still not "Immich"

FUTO Holdings owns the registered IMMICH mark. Use our own project name and say "works with the Immich app". Telling the Immich team about the project is worth doing; the storage abstraction work is something they said they would accept in small PRs.



<span class="tag">Hosting</span>

### Anyone can run an instance

With no billing, an instance is free to deploy on its owner's own Cloudflare account, for one family or as a multi-tenant service for a community. Orunbase builds and deploys it like any other baseline.







## orun-cloud already has most of the platform this needs

1.  **Lumen**

    Identity, orgs, RBAC and the edge API (billing and metering left out). Two new bounded-context Workers, `photos-worker` and `storage-hub-worker`, each with its own schema applied by `db-migrate`.

2.  **IR**

    The Cloudflare connection already exists, so a customer's own R2 is the cheapest first provider. Other storage providers become manifests in `specs/epics/saas-integration-registry`. Custody and credential minting already live in `apps/integrations-worker`.

3.  **Media**

    `semantic-image-search` already embeds images with Workers AI and ranks them in pgvector on Supabase. It is the seed of smart search, with R2 swapped for the hub adapter.

4.  **Agent**

    The orun box's dial-home protocol (`apps/compute-worker`, `apps/agents-worker`) is the pattern for the NAS agent: outbound only, a token per agent, a heartbeat.






## Ship the hub and timeline first, faces last

1.  **Phase 0**

    **Two-week spike.** Upload, thumbnail and timeline for one tenant on Workers, writing two copies (the user's own R2 and Google Drive), reading from whichever answers, and one scrub pass using each provider's checksum. Measure timeline scroll speed with thumbnails read from Drive through the edge cache. Sign the official app in against it (login, server info, upload, timeline sync). Record which endpoints the pinned app major calls, and whether its uploads are chunked.

2.  **Phase 1**

    **Hub and placement.** Copy policies, capacity-aware placement, scrub and repair, drain on removal. Adapters for the customer's R2/S3, Drive, Dropbox, OneDrive and WebDAV; the file index; copy and backup Workflows; the hub console.

3.  **Phase 2**

    **Photos core.** Assets, EXIF, thumbnails, albums, sharing, partner sharing, smart search on Workers AI, video under 100 MB, and import from an Immich server or Takeout.

4.  **Phase 3**

    **The hard parts.** Erasure coding and client-side encryption. On-device faces and people, large video through Stream, the NAS agent, and memories. Track Immich majors from here on.






## Five decisions only you can make



### Default policy

What a new library gets out of the box: one copy, two copies on different providers, or 3-2-1 once a NAS is connected. Recommend two copies as soon as two services are connected.



### Index database

Supabase Postgres (pgvector, like Lumen) or D1 for a Cloudflare-only install that is easier to self-host. D1 has no vector type, so search would use Vectorize.



### Which AI providers first

Proposed: the Immich ML server (full parity, private), Workers AI (already connected on a Cloudflare install) and the OpenAI-compatible adapter (covers Ollama and most self-hosted models). The existing OpenAI, Anthropic and OpenRouter manifests only need the `ai` capability added.



### Official app or our own

The official app is the fastest start, but ties us to Immich's API pace and the upload limit. A rebranded fork of the AGPL Flutter app could show copy status and policies, which the stock app cannot.



### Project name

Needed before the repo is public, since the IMMICH mark cannot be used.







## Sources

- [Immich architecture](https://docs.immich.app/developer/architecture) · [requirements](https://docs.immich.app/install/requirements) · [environment variables](https://docs.immich.app/install/environment-variables) · [API](https://docs.immich.app/api) · [users](https://docs.immich.app/administration/user-management) · [External Libraries](https://docs.immich.app/features/libraries)
- [v4.0.0 release](https://github.com/immich-app/immich/releases/tag/v4.0.0) · [v2.0.0 release](https://immich.app/blog/v2.0.0-release) · [S3 discussion](https://github.com/immich-app/immich/discussions/23745) · [FUTO two years later](https://immich.app/blog/futo-two-years-later) · [FUTO trademarks](https://trademark.justia.com/owners/futo-holdings-inc-5533362)
- [Workers AI EmbeddingGemma 2](https://developers.cloudflare.com/workers-ai/models/embeddinggemma-2/) · [Media Transformations for video](https://developers.cloudflare.com/stream/transform-videos/) · [Media Transformations binding](https://developers.cloudflare.com/changelog/post/2026-03-18-media-transformations-workers-binding/) · [Images HEIC support](https://developers.cloudflare.com/changelog/heic-support/) · [Images limits](https://developers.cloudflare.com/images/get-started/limits/)
- [Google Photos API changes](https://developers.googleblog.com/en/google-photos-picker-api-launch-and-library-api-updates/) · [Drive API scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth) · [restricted scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification) · [immich-go](https://github.com/simulot/immich-go)
- [Immich remote machine learning](https://docs.immich.app/guides/remote-machine-learning) · [Workers limits](https://developers.cloudflare.com/workers/platform/limits) · [Enterprise upload limits changelog](https://developers.cloudflare.com/changelog/post/2026-09-04-enterprise-self-serve-upload-limits/) · [Graph createUploadSession](https://learn.microsoft.com/en-us/graph/api/driveitem-createuploadsession) · [Google resumable uploads](https://docs.cloud.google.com/storage/docs/performing-resumable-uploads)
- [Immich PR \#22385 resumable uploads](https://github.com/immich-app/immich/pull/22385) · [PR \#31685 chunked uploads](https://github.com/immich-app/immich/pull/31685) · [issue \#21316](https://github.com/immich-app/immich/issues/21316) · [discussion \#26378](https://github.com/immich-app/immich/discussions/26378)

Not verified this session: Worker request body limits per plan (from general knowledge), whether the official app uploads in chunks, Dropbox and Microsoft review rules, and how EmbeddingGemma 2 compares with CLIP for photo search. Nothing here is legal advice.
