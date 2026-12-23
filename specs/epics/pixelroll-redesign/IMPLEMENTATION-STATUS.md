# pixelroll-redesign (PXD): implementation status

As-built ≠ intent. This file records what actually shipped, and every place the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| PXD0: the spec | Written; the owner chose The wall on 2026-12-23 | |
| PXD1: the look (PXD-1, PXD-2) | Built on `orun/PXD-redesign` | |
| PXD2: the landing page (PXD-3, PXD-4) | Built; it names the storage services the picker offers, without the five that wait for an app registration | |
| PXD3: arriving (PXD-5, PXD-6) | Built | |
| PXD4: home (PXD-7) | Built | |
| PXD5: the rest (PXD-8 to PXD-13) | Built, with the page of computers at home (PXG) | |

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
