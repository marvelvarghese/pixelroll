# pixelroll-redesign (PXD): implementation status

As-built ≠ intent. This file records what actually shipped, and every place the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| PXD0: the spec | Written; the owner chose The wall on 2026-12-23 | #75 |
| PXD1: the look (PXD-1, PXD-2) | Live on stage and prod | #75 |
| PXD2: the landing page (PXD-3, PXD-4) | Live on stage and prod; it names the storage services the picker offers, without the five that wait for an app registration | #75 |
| PXD3: arriving (PXD-5, PXD-6) | Live on stage and prod | #75 |
| PXD4: home (PXD-7) | Live on stage and prod | #75 |
| PXD5: the rest (PXD-8 to PXD-13) | Live on stage and prod, with the page of computers at home (PXG) | #75 |
| PXD6: the photos as on the phones (PXD-14 to PXD-20) | Begun: the wall and its sizes (PXD-14), the card from the left with years, months, filters and Sort by (PXD-15), the bar and search on a phone (PXD-16), a photo that opens out of its place (PXD-17), Share with the device's drawer (PXD-18), Settings in the apps' words and order (PXD-19), and what locking says and hides (PXD-20) | |

#75 brought the console to stage and the Workers to stage and prod. The console's deploy to prod stopped at its smoke check, which looked for the old title; #77 corrected that and brought it there.

#94 brought the wall and its sizes (PXD-14) to stage and prod on 31 December 2026.

## What was seen live
In Chromium, at 1280, 390 and 320 px, light and dark, with axe: no fault, no error in the browser's console, and no request to a third party.

- **Stage, 2026-12-23,** 125 checks. Without signing in: the landing page, the sign-up form, a shared link that is gone. As the stage test user, who has no storage: home, photos, albums, sharing, search, settings and eight of the pages behind it. Services without an app registration say "Not available yet" and are no links.
- **Prod, 2026-12-24,** 32 checks, nobody signed in: the landing page, the sign-up form, a shared link that is gone.
- **Not seen live:** anything signed in on prod, the email with the code, signing up as somebody new, and home with photos.

## Open
- **Behind a proxy that rewrites addresses** the console may not start. Next.js names script files after the route's folders, `(console)` among them; where a proxy sends the parentheses as `%28` and `%29`, Cloudflare redirects to the address with parentheses, without end. It was so for the signed-in pages before, and is now for signing in as well. It was seen only behind the proxy of a test environment. Avoiding it means moving the pages out of the route groups or changing how assets are served, and neither is small.
- **"By signing in you agree to the Acceptable Use Policy"** came with the baseline, and there is no such policy. What becomes of the sentence is the owner's to decide.

## Departures from the design
- **The app's pages moved** into the route group `src/app/(console)`, whose layout holds the providers. Addresses did not change. The root layout is left with fonts, the theme and `noindex`.
- **`/settings` is a page of its own now**, with the way to everything that is not in the menu. The name, address and id of the workspace, which it showed, are at `/settings/general`. The list beside the pages of settings and the drawer on a phone are gone.
- **The theme follows the device** where it was dark for everybody before. Who had chosen one keeps it.
- **Shared components kept names and props**, with two optional ones added: `level` on `EmptyState` (1 where it is all there is on the page) and `note` on `SourceFooter`.
- **A failed load** on the pages from the baseline (members, API keys, webhooks, audit and others) is now said by `LoadError`, in words and with "Try again", where the API's own code and message were shown before.
- **Choosing a plan** said "Free" when the plan could not be read. It says so now, and offers another try.
- **Signing out from the account page** goes through `signOut()`, as everywhere else.
- **A file over 2 GB for a plain WebDAV server** was refused as a fault of the storage (`upstream_error`), by an upload and by a copy, which tried again in vain. It is refused for its size now, before anything is sent.
- **A link straight to one's account** had no menu in a browser that had not seen a workspace. The person's own workspace is taken then.

## How it is tested
- `tests/web-console-next/src/look.test.ts`: contrast of every pair of colours in both themes, and no raw colours in the sources. `home.test.ts`: what home leads with, null included.
- `tests/web-console-next/browser`: `site`, `home` and `settings` are new; `a11y` runs axe over every page and dialog, wide and light and on a dark phone. `SHOTS=<folder>` makes pictures in these.
- The local stack has no billing, notifications, config, audit or profile. `settings` gives those answers itself, in the shapes of `packages/contracts`.

## Not tested
- A screen reader, a real phone, Safari and Firefox: only Chromium was run.
- Billing with a real payment provider, and signing in with a real Google or GitHub account.
- The landing page's speed from a real address: it was measured with a slowed connection and processor against a server on the same machine.
