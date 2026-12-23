# pixelroll-mobile-app: sign-in for phones, and deleting an account

**A design for review. Nothing of it is built.** It covers PXN-3 (sessions for phones, and Google and GitHub) and PXN-2 (deleting an account). Read against `identity-worker` at 1ef8e86.

## 1. As it is
- One session token, good for 30 days from signing in, used or not. Its hash is in `identity_sessions`. There is no list of sessions and no way to end another one.
- Google and GitHub: a signed `state`, checked against a cookie; then a redirect to a console address with **the session token in the fragment**. For a browser's own page that is acceptable. For an app it is not: another app could catch the address.
- On stage the login code is in the answer (`DEBUG_DELIVERY`), so stage protects nobody's photos. On prod neither provider is switched on (asked 2026-12-23).

## 2. Phones (PXN-3)
**Two tokens.** A phone that signs in says its name and gets
- an *access token*: today's session token, but for one hour. Every other Worker goes on as it does;
- a *renewal token*, 256 random bits, kept in the phone's Keystore and used at one route only.

`identity_devices`: id, user, name, kind, hash of the renewal token, hash of the one before, last used, revoked. `identity_sessions` gets `device_id`.

| Route | |
|---|---|
| `POST /v1/auth/login/complete` with `device: {name, kind}` | as today, and the renewal token |
| `POST /v1/auth/devices:renew` | a new pair |
| `GET /v1/auth/devices` | mine: name, kind, first and last use, which is this one |
| `DELETE /v1/auth/devices/{id}` | ends it and its access tokens, at its next request |
| `POST /v1/auth/logout` | ends the device too |

**Rotation that survives a cut line.** Each renewal gives a new token. If the answer is lost, the phone has only the old one, and must not be locked out of its backup. So the one before stays good until the new one is used for the first time, and then never again. If it does come after that, somebody else has a copy: the device is ended, the person is told by email, and it is in Security activity.

**An end.** 60 days without a renewal. No longest life: a backup should not stop because a year is over. What is dangerous (deleting the account, ending other devices) asks for signing in again within ten minutes.

**Limits.** Renewals per device and per address are limited at the edge. The app renews one at a time.

**Not in it:** binding tokens to a key in the phone's hardware (DPoP). It would make a stolen token useless, and every Worker's edge check would have to know it. Worth it later.

## 3. Google and GitHub, back into the app (PXN-3)
RFC 8252 and PKCE (RFC 7636): the phone's browser, never a page inside the app.

1. The app makes a secret (`verifier`) and a random `app_state`, and opens a browser tab at `GET /v1/auth/oauth/{provider}/start?client=android&code_challenge=…&app_state=…`. **It names no return address**: each client's one is a setting (`OAUTH_APP_CLIENTS`), empty by default.
2. The server signs client, challenge and `app_state` into its own `state`. Cookie and checks stay as they are.
3. After the provider, instead of a session the server makes a *code*: random, for 60 seconds, for one use, kept as a hash with the user, the client and the challenge. It redirects to the app's address with the code and `app_state`.
4. The app checks `app_state` and sends code, `verifier` and device to `POST /v1/auth/app:exchange`. Only then is there a session. A code used twice ends the device it gave.

The session is in no address, no history and no log. Another app that catches the code has no `verifier`.

**The return address:** a link that Android has verified for our domain, once there is one. Until then `<application id>:/signin`, a scheme of the app's own; that is what PKCE is for. The console can move to the same exchange later and stop putting tokens into fragments.

The app shows a provider's button only if the server lists it.

## 4. Deleting an account (PXN-2)
**The person** goes to Account in the app or the web, or to a public page `/delete-account`, and signs in afresh. They see, from the server, what goes: libraries, albums, links, phones; which workspaces end and who else is in them; how many files are in which storage. They choose about those files, type the word, and it is done.

- **Files in their own storage stay**, unless they choose otherwise. Files under a lock cannot be deleted before its date, and that is said.
- **A workspace with others in it** is given to one of them first, or ends for all, with their names shown.
- **At once:** the account is closed, every session, phone, API key and link ends, and the address is free to sign up anew.
- **After it:** a row in `identity_deletions` and a cron that asks each Worker, `POST /v1/internal/users/{usr}:delete`, until every one has said that nothing is left. Each may be asked again. `member-ended` in photos-worker and immich-gateway-worker does part of this already.
- **Order:** files first if chosen, because that needs the storage's credentials; then photos, then credentials, then memberships, then identity.
- **Done** is an email, and a test that looks in every table with a person's id in it.

## 5. For the owner to decide
| | Proposed |
|---|---|
| Can it be undone for some days? | No. Google does not take a frozen account for a deleted one, and a clear question before is simpler |
| What is kept | Invoices, where the law asks. Security events without address or name, 90 days |
| How long a phone may be silent | 60 days |

## 6. Pull requests
1. Devices: table, renewal, list, end (identity, contracts, SDK). 2. The console's list of phones. 3. The app's exchange. 4. Deleting: the Workers' part. 5. Deleting: the pages. The app follows each.
