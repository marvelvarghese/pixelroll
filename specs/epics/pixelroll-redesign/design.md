# pixelroll-redesign: design

Refines the grand design (`../pixelroll-photos-hub/design.md`) §3 and the console's design. Checked against the code of `orun/PXC-console` at 660d13b, and again at its frozen head, 5efc97a on `orun/PXC-13-on-main`.

## 1. The resource
No table and no migration. One internal route and two optional fields (§6.1, §6.2). What a page remembers about first steps that were skipped is in the browser (§5.3).

## 2. The look

### 2.1 How it reaches every page
The console's pages take their colours from CSS variables in `src/styles/globals.css`, named in `tailwind.config.mjs`, and are put together from `src/components/ui` and `src/components/photos/page-parts.tsx`. The look goes into those four places. A page written against them, on this branch or another, changes with them.

- **Variables keep their names** (`--primary`, `--card`, `--destructive-text` and the rest). New ones are added beside them.
- **Shared components keep their names, props and variants.** New variants may be added.
- **A picture inside a button lets presses through** (`pointer-events-none` in `photo-image.tsx`). One that arrives while the button is pressed must not take the press with it.
- **A page may not name a colour, a font or a shadow of its own.** A unit test reads the sources and refuses raw colours in class names, with a short list of exceptions (a photo's own backdrop, a provider's mark).

### 2.2 What it consists of
- **Colour.** Light and dark, each designed. The brand's colour is never red, amber or green: those say whether photos are safe. State is never told by colour alone.
- **Type.** Two families at most, in the Latin subset, as `woff2` files of ours under the SIL Open Font License, with a fallback of similar width so that the page does not jump. Nothing under 13 px.
- **Mark.** A symbol that reads at 16 px, a wordmark set in the headline face, an SVG favicon that follows the theme, and PNG icons for phones. The product's name comes from the deployment's settings as it does today, so a fork shows its own.
- **Motion.** It answers an act or shows a change of state, in 120 to 280 ms. With reduced motion there is none.
- **Contrast.** 4.5:1 for words, 3:1 for the edges of controls and for the focus ring, in both themes.

The owner chose **The wall** on 2026-12-23, from three directions drawn as working pages. Photos touch, with a joint of 4 px, and they are the only thing that is loud: they frame the landing page and the pages where people come in, and they are most of home. Everything else is quiet.

| | Light | Dark |
|---|---|---|
| Background | white | black, so that a photo has no frame |
| Brand (`--primary`) | petrol, `186 100% 19%` | pale petrol, `182 63% 74%` |
| Between photos (`--wall`) | 4 px | 4 px |
| Edge of a control (`--field`) | 3:1 or more on the background | the same |
| Words on a photo | on a white or dark plate (`--on-photo`, `--scrim`), never on the photo itself | the same |

- **Face:** Mona Sans, one variable file with its width axis. Headings are set a little wide (`type-wide`). No second family; identifiers use the system's monospace face.
- **Shapes:** buttons are pills, cards and fields have rounded corners, photos have none.
- **On a phone** photos reach the edges of the screen, on home, in the timeline and in albums.
- **Navigation** on a wide window is a rail of 80 px with an icon over each word, so that photos get the width. It holds four places (§5.4).
- **The theme** follows the device until a person chooses.
- **Photos on our own pages** are 22 by Carol M. Highsmith from the Library of Congress, which knows of no restrictions on them. No person can be recognised in any. NOTICE lists each.

### 2.3 Words
"I want less instruction set, make it simple, don't do it like a document" (the owner, 2026-12-23). So:
- A page has a title and no introduction. A label or a button that is clear has no text beside it.
- An empty page has one line and one button. A choice explains itself once it is chosen, or when it cannot be chosen; a screen reader hears it before.
- What only some want to read is behind "Learn more" (`More` in `page-parts.tsx`).
- What stays, in few words: what cannot be undone, an error with what to do, how many copies there are, names for screen readers, the licence and credits. What is said about locks and encryption is not shortened (§2.4); it is behind "Learn more" where nothing is being confirmed at that moment.

### 2.4 What the console does that must stay
- **Logging out** calls `signOut()` from `useSession`, which ends the session on the server. `setToken(null)` does not.
- **A picture from the server** goes through `asPicture` before it is shown, on home as well.
- **What is said about locks and encryption** is exactly what the server does. Those texts are not shortened or reworded without the console's owner.
- **Photos that are not encrypted in an encrypted library** stay marked wherever photos are shown.
- **An upload** may ask first which library it goes to. Home's "Add photos" uses `useUpload` and so asks too.
- **Names that people and tests find things by** (labels and roles) change only on purpose, with the browser tests.

## 3. The landing page (`/`)

### 3.1 How it is served
`page.tsx` becomes a server component and sends the whole page as HTML. Somebody who is signed in goes on into the app. The session is in the browser's storage, so the server cannot know: a few lines of script in the page's head look for it and leave before anything is painted. Without script a visitor reads the page and follows its links.

The page does not load the app: no query client, no command palette. Those providers move from the root layout to the layouts that need them.

### 3.2 What it says
A headline, one sentence, one button; then where a photo is, the family, and the storage services as a plain row. Photos do the rest.

| Said | Because |
|---|---|
| All your photos, on storage that is yours | grand design §1.5, D3 |
| Connect two, and every photo is kept in both, checked and repaired | roles, grand design §1.4; PXP-6, PXP-7 |
| See where every photo is, with an example of two copies | the photo's details |
| A library each; shared albums; phone backup with the Immich app | PXC-8, PXC-12, PXK |
| Names of storage services | what the console's picker offers, without the five drives nobody can sign in to yet (risk PXD-B); one list, `components/site/storage-names.ts` |
| Not affiliated; GNU AGPL v3, source code; who took the photos | NOTICE |

**Not said:** smart search (paused), end-to-end encryption (waits for an outside review), prices, numbers of users, ratings, certifications, "never lose a photo", the home agent before it can be downloaded. That one storage means one copy follows from "Connect two", and home says so to whoever has one.

### 3.3 Found and shared
Title, description, canonical address, Open Graph and Twitter tags, and a preview picture of ours at 1200×630 served from the console. The address comes from the request's host, because there is no domain yet. Only `/` may be indexed: every other page says `noindex`, `/share` and `/join` above all.

## 4. Arriving
The calls stay as they are: `loginStart`, `loginComplete`, `listOAuthProviders`, `oauthStartUrl`, `resolvePostAuthDestination`, `keptInvitation`.

- **One form, two ways in.** The API does not tell a new address from a known one before the code is entered, and the page does not pretend to. `/login` is for coming back and `/login?new` for signing up: other words, the same steps, and a link between them.
- **The code step** says where the code went, lets another be sent and the address be changed, and signs in with the Enter key. What goes wrong is said beside the field and stays there.
- **OAuth** buttons only for providers the API lists.
- **An invitation** that waits is named on the page ("You are joining a workspace"), and signing in goes to `/join` as today, before first steps.
- **The token tab** and the choice of API stay out of prod.
- **Onboarding** makes the personal workspace where the login did not, as today, says what it is doing, and offers another try when it fails.

### 4.1 First steps
Connect storage, add photos, connect the phone. Each is a link to the page that does it, and says when it is done from what the API knows: a connection exists, a photo exists, an Immich server exists. They can be put away together, and shown again. They are shown after signing up and wait on the home page, in the same component. Who may not connect storage (a member or viewer) is told who can, and is not given the button.

## 5. Home (`/orgs/{slug}/home`)

### 5.1 Where it is
`orgHomePath` leads here under the Solo profile, so signing in, `/`, the workspace switcher and "back to app" all do. The timeline keeps its address. The menu is that of §5.4.

### 5.2 What it shows, and from where
| Part | Route | When it cannot be read |
|---|---|---|
| Copies: last copy, no good copy, missing a copy | `GET storage/health` | "could not be checked", with the last full check if known |
| What needs you | health, `GET storage/connections`, `GET invitations` | the items that are known, and a line that says some could not be read |
| Storage used | `GET storage/connections` | "not known" for the one that has no figure; no total is made up |
| Recent photos | `GET photos/timeline/buckets`, then the newest month | an error with Try again, in its place. Photos of an encrypted library that is not open in this tab show as closed, with the way to open it |
| On this day | `GET photos/memories` | left out when there are none; an error is said |

Each part loads and fails by itself. `safetyOf` in `components/photos/storage.ts` stays the one place that says what the counts mean, so home and the Storage page cannot disagree.

### 5.3 What leads
A pure function decides, and unit tests hold it to this order:
1. Counts not known: "could not be checked". Never green, never 0.
2. A photo has no good copy.
3. Photos are down to their last copy.
4. Photos miss a copy, two or more are left.
5. No storage: first steps.
6. Storage and no photos: add photos.
7. One storage only: every photo has the one copy that was asked for; add a backup.
8. All copies are there, with the date of the last check.

A connection that needs a person (`breakerReason: auth`), one that is nearly full and an invitation about to end are listed under it. A connection that comes back by itself is told, and not asked about.

First steps that were put away are remembered per workspace in the browser. On another device they show again until they are done, which costs a click.

### 5.4 The menu
The owner found twelve entries too many on a desktop (2026-12-23).

- **The menu:** Home, Photos, Albums, Sharing. No headings. A phone has the same four as tabs, and no drawer.
- **Search** is one field above every page, and not in the menu. On the page of search it is that page's own field. On a phone it is a button in the top bar.
- **Storage** is one line below the menu, which leads to it: "All safe, 2 copies"; "Making copies"; "One copy each"; "No storage"; "Storage needs you" where a person can do something; "Could not be checked", which is never said as safe. The number is said only where no policy exists, since it then holds for every photo.
- **Everything else** is on one page behind the person's initials, `/settings`: Storage, People and Import first; under "More" Libraries, AI, Apps, General, Notifications, Billing & plan and Config; then the account, with light or dark and signing out. Each page keeps its address and has the way back above it. What `/settings` was is at `/settings/general`.
- **The way there where it is needed:** Connect storage on Home and Photos while there is none, Import beside Upload, Invite and Share an album in Sharing.
- **The workspace switcher** is there only for somebody who is in more than one.
- **The command palette** finds every page, and none that the edge refuses.
- From home: uploading and finding a photo take one press, connecting storage, inviting and sharing an album two, before one says which album. `menu.test.mjs` counts them, on a desktop and a phone.

## 6. The rest
Settings, billing, account and security, `/share`, `/join`, the Immich authorize page, error and not-found pages. Their behaviour stays. An invitation, and a shared link that asks for a password or no longer works, stand in the same wall as signing in; shared photos themselves do not, so that nobody takes ours for theirs. Baseline words that do not fit a family ("Organization", "control plane") are replaced where the Solo profile shows them. Billing keeps its plans and prices as they are.

### 6.1 Services that cannot be signed in to yet
Google Drive, Dropbox, OneDrive, Box, pCloud and Google Photos need an app that the deployment's owner registers. Without it the sign-in answered `provider_not_configured`, one step too late.

- `integrations-worker` answers `POST /v1/internal/storage-oauth/available`: for each provider the access levels that can be signed in to. Only when everything a sign-in needs is set, and never what is missing.
- `storage-hub-worker` (`GET storage/providers`) and `photos-worker` (`GET photos/imports/sources`) put it into the optional field `available`, for each access level too. They wait 1.5 s at most; without an answer the field is left out and the list is what it was.
- The console shows what is not available below the rest, as text. It keeps no list of its own. The refusal at the sign-in stays for when the field is missing. Connections that exist do not look at it.

### 6.2 How large a file may be
Said in one line where it matters, and by whoever knows it:

- **The Immich app** sends files of up to 95 MB. The page of an Immich server says so, with a link to Photos, where larger videos can be uploaded. It also says that the whole address is entered again after signing out.
- **The storage.** A service's preset or manifest may carry `maxFileBytes`, only where the limit is low enough to matter: 2 GB on a plain WebDAV server (Synology, Koofr, others) and on pCloud. The page that connects it shows it. The console has no list.
- **A refusal** gives the limit and what to do instead. `large_upload_unsupported` carries `maxBytes` in its details. A plain WebDAV server's limit is known before anything is sent: until PXD-12 it came back as a fault of the storage. A shared link does not send a file over 95 MB at all.

## 7. States, access, size
- Every page: loading, empty, failing, partly failing, without permission.
- WCAG 2.2 AA: no axe fault on any page in either theme; keyboard, visible focus, reduced motion, targets of 24 px or more and 44 px on touch, 320 px without scrolling sideways.
- The landing page: script of its own of 5 kB or less beside what Next.js puts on every page (100 kB) and largest paint under 2.5 s on a slow phone (1.1 s measured here with 1.6 Mbit/s, 150 ms and a processor slowed four times; the server was on the same machine), measured on the production build.

## 8. Events, secrets, and integrations
None. No analytics. No request to a third party from any page.

## 9. The photos as on the phones (PXD6)
The owner wants what was designed for the phone apps on the website too (2026-12-31). It is in `../pixelroll-mobile-app/look.md`; this says what a browser makes of it. Colours, type, words and the menu stay those of §2 and §5.4.

| On the phones | On the website |
|---|---|
| The wall from one across to fifteen, by pinching | The same sizes: two fingers, Ctrl and the wheel, `+` and `-`, and a button |
| One wall without the names of months at first; a switch brings them back | The same. Where photos are large there is one pixel between them, and none where they are small |
| The card from the left, by a drag or the date | The date opens it; a drag from the left does too on a touch screen, starting clear of the browser's own Back |
| Newest at the bottom on iPhone, at the top on Android, at first | At the top at first, as it was; Sort by turns it round |
| A photo grows out of its square and is pulled down to close | The same, in the page; Back and Escape too |
| Search grows out of its button | On a phone's width. On a wide window the field stays above every page (§5.4) |
| Share opens the phone's drawer | Where the browser has one; elsewhere a link |
| Locked opens with a face or a finger | A browser has no such lock we could rely on; see PXD-J |
| Haptics | None |
| Move to Locked reaches the phone's own photos app | It cannot from a browser, and the question says so |

Order, sizes and the names of months are remembered in the browser. The address says which years, months and filters are shown.

## 10. Out of scope
A custom domain, email templates, a blog or docs site, prices, translations, a phone app, and any change to the API beyond PXD-11, PXD-12 and PXA-15.
