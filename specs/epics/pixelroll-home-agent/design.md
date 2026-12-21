# pixelroll-home-agent — design

Refines the grand design (`../pixelroll-photos-hub/design.md`). Worker and package names are confirmed against the bootstrapped repository when the first task of this epic starts.

## 1. The resource
`agent` (id `agt_…`: tenant_id, name, version, last_heartbeat, capabilities storage|ml|transcode, token hash). Agent-backed connections use provider `home-agent` with a path on the agent.

## 2. The API
Agent pairing `POST /v1/organizations/{org}/storage/agents:pair` (one-time code), agent channel over HTTPS long-poll or WebSocket to an AgentSession DO (WebSocket support through the user's network assumed, not this sandbox), work items: list, stat, read(range), write(chunk), delete, predict, transcode.

## 3. The console
Storage → Agents: pair, status, version, capabilities, revoke.

## 4. Events, secrets, and integrations
Agent token stored hashed; per-agent rate limits; ML proxy forwards `/predict` to a local Immich ML URL; ffmpeg task returns thumbnails and transcodes written to the user's storage.

## 5. Out of scope
Running the agent for users; mobile agents.
