# Epic: pixelroll-redesign (PXD)

**PixelRoll still looks like the baseline it was built from, has no page for somebody who has not signed in, and opens on a grid of photos that does not say whether they are safe. This epic gives it a look of its own, a public landing page, a clear way in, and a home page. The design idea is that the look lives in tokens and shared components, so that every page takes it on, those of other epics included.**

Visitors deciding whether to trust PixelRoll with their photos, people signing up or coming back, and everyone who uses it daily. When it ships, a stranger can read what it does, sign up, connect storage, and see at a glance whether their photos are safe.

This epic follows the grand epic [`pixelroll-photos-hub`](../pixelroll-photos-hub/) (PX) and builds on [`pixelroll-console`](../pixelroll-console/) (PXC), which listed a marketing site as out of scope. Section numbers like "grand design §1.3" refer to the grand epic's `design.md`.

## Status
| Field | Value |
|-------|-------|
| Status | Built on its branch, in review; the look is The wall |
| Cluster | **PXD** (PXD0–PXD6) |
| Owner(s) | `apps/web-console-next` · `tests/web-console-next` |
| Builds on | The console (PXC), the photos API (PXA), placement (PXP), the auth flows of `identity-worker` as they are |
| Changes | Pages, tokens and shared components of the console. Two optional fields on lists of the API (PXD-11, PXD-12). No migration. |
| Decisions locked | (1) The owner sees two or three directions and chooses before the look is built. (2) No new backend: every page reads routes that exist. The one addition is PXD-11, agreed on 2026-12-23. (3) A count that could not be made is shown as "could not be checked", never as 0 or as "all is well". (4) Nothing on the landing page that is not true. (5) Fonts and pictures are served by us, and no page calls a third party. (6) Names and props of shared components stay. |
| Gate | Merges after the console. The look (PXD1) lands first. |
| Shipped as | |

## Read order
1. `design.md`: the look, the pages, the data they read, what is out of scope
2. `implementation-plan.md`: the milestones and what "done" means for each
3. `risks-and-open-questions.md`: what could go wrong and what was decided
4. `IMPLEMENTATION-STATUS.md`: what actually shipped (kept distinct from intent)

## Milestones at a glance
| Milestone | What it lands | Done when |
|---|---|---|
| PXD0: the spec | this doc set | on `main` with the epic's first pull request |
| PXD1: the look | tokens, fonts, mark, shared components, the app's frame | every page that exists is in the new look, and no page's code had to change for it |
| PXD2: the landing page | `/` for visitors | it reads without script or account, and a link to it shows a preview |
| PXD3: arriving | sign-up, sign-in, first steps | a new person goes from `/` to their first photo, and can skip every step |
| PXD4: home | the page after sign-in | it says how safe the photos are, also when that is not known and when there are none |
| PXD5: the rest | settings, billing, account, `/share`, `/join`, the Immich authorize page | no page looks like the baseline, and axe finds nothing |
| PXD6: the photos as on the phones | the wall's sizes, the card from the left, Sort by, one bar, photos that open out of their place | whoever knows the app finds their way on the website without looking |
