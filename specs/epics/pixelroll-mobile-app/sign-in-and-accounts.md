# pixelroll-mobile-app: sign-in for phones, and deleting an account

**Sections 2 and 3 are built (#77); the console's list of phones is built and not merged; section 4 is not built.** It covers PXN-3 (sessions for phones, and Google and GitHub) and PXN-2 (deleting an account). Read against `identity-worker` at 1ef8e86.

## 1. As it is
- One session token, good for 30 days from signing in, used or not. Its hash is in `identity_sessions`. There is no list of sessions and no way to end another one.
- Google and GitHub: a signed `state`, checked against a cookie; then a redirect to a console address with **the session token in the fragment**. For a browser's own page that is acceptable. For an app it is not: another app could catch the address.
- On stage the login code is in the answer (`DEBUG_DELIVERY`), so stage protects nobody's photos. On prod neither provider is switched on (asked 2026-12-23).

## 2. Phones (PXN-3)
**Two tokens.** A phone that signs in says its name and gets
- an *access token*: today's session token, but for one hour. Every other Worker goes on as it does;
- a *renewal token*, 256 random bits, kept in the phone's Keystore and used at one route only.

`identity_devices`: id, user, name, kind, what was used to sign in, hashes of the renewal token, last used, revoked. `identity_sessions` gets `device_id`. A renewal token is `spr_dev_<id>.<family>.<secret>`: the family stays the same for one phone, so a made-up token ends nobody's phone and an old real one is known for what it is.

| Route | |
|---|---|
| `POST /v1/auth/login/complete` with `device: {name, kind}` | as today, and the renewal token |
| `POST /v1/auth/devices:renew` | a new pair |
| `GET /v1/auth/devices` | mine: name, kind, first and last use, which is this one |
| `DELETE /v1/auth/devices/{id}` | ends it and its access tokens. The edge remembers who a token is for 30 seconds, so within that |
| `POST /v1/auth/logout` | ends the device too |

**Rotation that survives a cut line.** Each renewal gives a new token. If the answer is lost, the phone has only the old one, and must not be locked out of its backup. So the one before stays good until the new one is used for the first time, and then never again. If it does come after that, somebody else has a copy: the device is ended. Email does not reach anybody on prod before there is a domain, so Security activity (`device.ended`, `why: copied`) and a notice in the app, which then finds itself signed out, carry the warning alone. A token that is refused for its age or for a closed account warns nobody.

**One line only.** A renewal is one `UPDATE … RETURNING`. Two at once with the same token give two answers, and only the later one's token is good; using the other ends the device. So the app renews one at a time, behind a lock.

**The access tokens from before** end 60 seconds after a renewal, not at once: uploads under way finish.

**Asked at each renewal:** the account is open, the device is not ended, and the Google or GitHub identity it was signed in with is still linked.

**Sessions from before the migration** have no device and go on until their 30 days are over.

**An end.** 60 days without a renewal. No longest life: a backup should not stop because a year is over. Deleting the account asks for signing in again within ten minutes (section 4). Ending another device does not: it is what somebody does in a hurry when a phone is lost, and the worst a thief can do with it is sign others out.

**Limits.** The edge's limit for all of `/v1/auth`, by address.

**Not in it:** binding tokens to a key in the phone's hardware (DPoP). It would make a stolen token useless, and every Worker's edge check would have to know it. Worth it later.

## 3. Google and GitHub, back into the app (PXN-3)
RFC 8252 and PKCE (RFC 7636): the phone's browser, never a page inside the app.

1. The app makes a secret (`verifier`) and a random `app_state`, and opens a browser tab at `GET /v1/auth/oauth/{provider}/start?client=android&code_challenge=…&code_challenge_method=S256&app_state=…`. Without S256 it is refused. **It names no return address**: each client's one is a setting (`OAUTH_APP_CLIENTS`), empty by default.
2. The server signs client, challenge and `app_state` into its own `state`. Cookie and checks stay as they are.
3. After the provider, instead of a session the server makes a *code*: random, for 60 seconds, for one use, kept as a hash with the user, the client and the challenge. It redirects to the app's address with the code and `app_state`.
4. The app checks `app_state` and sends code, `verifier` and device to `POST /v1/auth/app:exchange`. Only then is there a session. The code is used up in one `UPDATE`. A second time with the right verifier ends the device it gave; without it, nothing happens.

Tokens, codes and verifiers are in no log and no event, and a test looks for them in both.

The session is in no address, no history and no log. Another app that catches the code has no `verifier`.

**The return address:** a link that Android has verified for our domain, once there is one. Until then `<application id>:/signin`, a scheme of the app's own; that is what PKCE is for. The console can move to the same exchange later and stop putting tokens into fragments.

The app shows a provider's button only if the server lists it.

## 4. Deleting an account (PXN-2)
**The person** goes to Account in the app or the web, or to a public page `/delete-account`, and signs in afresh, within ten minutes before.

**Afresh has to be proven.** Google may answer without asking anybody anything, and [does not take a request to sign in again](https://developers.google.com/identity/siwg/security-bundle) (read 2026-12-23; its `prompt` knows only `none`, `consent` and `select_account`). What it can say is `auth_time`, when that browser last signed in to Google, if "Session age claims" is switched on for our client and the claim is asked for. That counts if it is less than ten minutes old, which it seldom is. GitHub says nothing of the kind. So the rule for both is a code by email, and `auth_time` only spares it. Where email is not delivered (prod today) those accounts cannot be deleted by themselves yet, so **a domain that sends email comes before deletion goes live**. They see, from the server, what goes: libraries, albums, links, phones; which workspaces end and who else is in them; how many files are in which storage. They choose about those files, type the word, and it is done.

As built (PR 4 and 5):

- **Off unless switched on.** `ACCOUNT_DELETION` in identity-worker is `on` locally and on stage. On prod it is not set: no route, no cron, no page, and nothing is erased.
- **Files in their own storage stay**, unless the person chose, in words and with nothing chosen for them, that they go. Then those PixelRoll wrote are deleted, never one that was there before it was a photo. In a workspace that goes on, what was made from their photos goes and the photos' own files follow the choice.
- **A workspace with others in it** has to have another owner first; the account cannot be deleted before that. It is asked again in the statement that closes the account.
- **What others see stays with them:** photos in libraries that others are in become the library's owner's; an owned library goes to an editor before a viewer. What only this person could see goes. Albums and stacks of theirs go too, not the photos others put in them. The same is done for workspaces they had left or been removed from.
- **At once,** in one statement list: the account is closed; sessions, phones, API keys, invitations and roles end. In the first step after it: shared links, Immich passwords and keys, home agents (those last, if files on them are to go). The subscription is ended with the provider, not at the end of the month.
- **Signing in to a closed account** answers `account_closed`. The address is free once everything is gone.
- **Who may erase what** is read by each Worker from `identity_deletions` and `identity_deletion_workspaces` (@saas/db/erasure), never taken from the call: a workspace only if it is noted as ending, is closed, and nobody is in it.
- **Order** for each workspace: photos and files, hostnames, subscription, and when all three are done its rows. Then what the person had in workspaces that go on, the last mail, and the person. The row that says so goes last each time, together with the note that it is done, so a run may be cut off anywhere.
- **Photos are looked at twice,** ten minutes apart, for what was still being written.
- **A storage that does not delete** is asked for a week from the first try or the last file it let go. Then the rest goes on, and the last mail says how many files are left. Files on the storage of a workspace that goes on go by way of its trash and are not in that number.
- **A Worker that fails** is asked again at growing distances. After ten times the deletion is `stuck`: in the log, and as a number in identity-worker's `/health`. One that is not over after ten days is counted there as well. It is still tried once a day. There is no admin page for it yet.
- **The last mail** goes to the address in the account's own row, which goes right after; nothing else keeps it.
- **Backups:** Cloudflare can put D1 back to any minute of the last 30 days (7 on the free plan), and nothing can be taken out of that. The page says so.

- **On stage, for test addresses alone.** Stage gives the code to whoever asks for it, so there an address proves nothing. With `DEBUG_DELIVERY` anywhere but local and dev, only `…@pixelroll.test` can be deleted; for everybody else it is as on prod.
- **`ACCOUNT_DELETION_UNDO_DAYS` only delays.** Nothing stops a deletion in those days yet, so it is not to be set before there is a way to, which the owner decides.

What is kept outside the databases, and what becomes of it when a workspace ends (`ended.ts` in storage-hub-worker, `account-deleted.ts` in photos-worker; the test looks into every kind):

| Where | What it held | Afterwards |
|---|---|---|
| UploadSession | a file's name and path, and its last bytes | called off and cleared. Those of a person who leaves a workspace that goes on clear themselves, within days |
| TransferQueue | the names of the sessions of its large copies | sessions ended, cleared |
| AgentSession | which agent, a hash of its token | channel closed, cleared |
| ConnectionGovernor, FileIndexer | ids of tenant and connection, how fast it answers, how far it read | cleared |
| PoolLedger | ids of connections, bytes used | cleared |
| PlacementKeeper | id of the tenant, what to look at next | cleared |
| PeopleIndex | ids of tenant and library; in memory, faces as numbers | cleared, memory too |
| AiRunner | ids of the tenant and its models, calls counted | cleared |
| RateLimiterDO (api-edge) | counts, in memory only | gone when it is put out of memory |
| Workflow runs (photos, imports, checks) | ids, and what a step answered | Cloudflare deletes them, after 30 days at most |
| KV of api-edge | answers kept for a repeated request | 24 hours |

**What was given at a provider** is taken back there, once no file needs it, at Google, Dropbox and Box: one try, and nothing waits for it. Not where another workspace is connected to the same account, for it would lose it too. OneDrive and pCloud have no documented call for one app, and access keys (R2, S3, Azure, WebDAV) end only where they were made: open is to say so in the last mail.

### Where a person is
Read from every migration on 2026-12-24: the tables with a person's id, name, address or IP. The test of PXN-2 reads the schema the same way, so a new table with such a column fails it until somebody says here what becomes of it.

| Worker | Tables | What becomes of them (proposed) |
|---|---|---|
| identity | `identity_users`, `_auth_identities`, `_login_challenges`, `_sessions`, `_devices`, `_app_codes` | deleted; the user's row last, and until then closed and without its address |
| identity | `identity_security_events` | kept 90 days without user, IP and program |
| identity | `identity_api_keys`, `_service_principals` (made or revoked by them) | keys they made end; the rest says "deleted" in place of the person |
| membership | `membership_organization_members`, `_role_assignments`, `_organization_invitations` | deleted; invitations they sent end |
| notifications | `_preferences`, `_notifications` (to them) | deleted |
| photos | `photos_shared_link`, `_library_member`, `_partner`, `_album_member`, `_activity`, `_tag`, `_memory`, `_device_cursor`, `_camera_folder`, `_upload`, `_import*` | deleted |
| photos | `photos_asset`, `_album`, `_stack` (owned) | deleted with the workspace, or given to its new owner with it |
| photos | `_album_asset.added_by`, `_asset_edit.updated_by`, `_face.by_user`, `_library_encryption`, `_ai_connection` | "deleted" in place of the person |
| Immich gateway | `immich_session*`, `_api_key`, `_app_password`, `_oauth_code`, `_user`, `_server_member`, `_sync_ack` | deleted; their servers go with the workspace |
| home agent | `home_agent`, `home_agent_code` | end with the workspace |
| integrations | credentials, grants, connects | erased with the workspace, after the files if those were chosen |
| events | `events_event_log`, `events_audit_entries` | with the workspace; in a workspace that goes on, "deleted" in place of the person |
| billing | `billing_billing_customers` | the subscription ends; what the law asks for is kept |
| config, storage, support | `created_by`, `verified_by`, `asked_by`, `alert_email`, `actor_id` | "deleted" in place of the person |

`photos-worker` and the Immich gateway already end a person's sharing when they leave a workspace (`member-ended.ts`). Deleting starts with that.

## 5. For the owner to decide
| | Proposed |
|---|---|
| Can it be undone for some days? (`ACCOUNT_DELETION_UNDO_DAYS`, 0) | No. Google does not take a frozen account for a deleted one, and a clear question before is simpler |
| What is kept (`ACCOUNT_DELETION_KEEP`, one list) | Invoices, where the law asks. Security events without address or name, 90 days |
| How long a phone may be silent | 60 days |

## 6. Pull requests
1. Devices: table, renewal, list, end (identity, contracts, SDK). 2. The app's exchange. 3. The console's list of phones. 4. Deleting: the Workers' part. 5. Deleting: the pages. The app follows each.
