# Licence review, 24 December 2026

Made by an AI coding agent on the code of [#77](https://github.com/marvelvarghese/pixelroll/pull/77) (`41ab3bb`). **This is not legal advice.** It says what is in the repository and what the licences' texts ask for. Risk PXO-A stays open until a lawyer has looked at the list at the end. The Android app keeps its own notices and was not looked at.

## In short

- Nothing that ships has a licence that conflicts with AGPL-3.0, as far as the licences' own texts and the usual reading of them go. No copyleft code of others was found in what ships, apart from what is derived from Immich, which is AGPL-3.0 as PixelRoll is.
- Two notices were missing, and are there now: the home agent and the console's pages contained others' code without the licence texts it asks for.
- One comparison was not made: PixelRoll's Immich gateway against Immich's own source.

## What ships

| Part | Others' code in it | Handed to people? |
|---|---|---|
| Home agent | 8 Go modules and Go itself: ISC (coder/websocket), BSD-2-Clause (go-smb2, pkg/sftp), BSD-3-Clause (the rest) | Yes, as a program. Its licences ask for their text with a binary |
| Console, in the browser | 61 npm packages, Next.js's own copy of React and Tailwind's base styles: MIT, ISC (lucide-react), Apache-2.0 (@swc/helpers, class-variance-authority, @polar-sh/checkout), 0BSD (tslib) | Yes, to every visitor |
| Console, on the server | Next.js, OpenNext and what they bring; mostly MIT and Apache-2.0 | No, it runs on Cloudflare |
| billing-worker | @polar-sh/sdk, standardwebhooks, @stablelib/base64 and zod (MIT), fast-sha256 (Unlicense) | No |
| The other 15 Workers | none from npm | No |

How it was found: for the console, the bundler's own list of the modules in the pages; for the Workers, a bundle of each; for the agent, `go list -deps` for Linux, macOS and Windows.

Worth knowing:

- **@polar-sh/sdk 0.48.1** names no licence in its package.json. Its README and its repository say MIT, and later versions declare it.
- **@polar-sh/checkout, qrcode-generator and react-remove-scroll-bar** name a licence but bring no text. The notice gives the licence's usual text with their authors' names.
- **libvips (LGPL-3.0)** comes with `sharp`, which Next.js installs on a developer's machine. It is not in the console's Worker.
- Tools that only build or test (wrangler, Terraform providers, eslint) are not handed to anyone and were not looked at one by one.
- ffmpeg is not part of the agent: people install it themselves, and the agent runs it as a program of its own.

## Added with this review

- `pixelroll-agent licenses`, and `LICENSES.txt` beside the programs of a release: the texts of all modules, Go's and the AGPL.
- `/third-party.txt` on the console, linked below its pages as "Work of others": the texts of all packages, the font's licence, GeoNames and the photographs. GeoNames asks to be named (CC BY 4.0); until now only NOTICE did.
- `tooling/attribution/notices.mjs` makes both, and refuses a licence that it does not know. A test of the agent and one of the console fail when a dependency has no text there.
- NOTICE: the face below, others' trademarks, and where the texts are.

## Pictures, fonts and data

| What | Source and licence | Checked |
|---|---|---|
| 22 photographs in `public/wall`, and `preview.jpg` made of them | Carol M. Highsmith, Library of Congress; "No known restrictions on publication" | Each of the 22 records names her and says so. That each file is the picture of its record was compared by title only |
| Mona Sans | SIL OFL 1.1 | The files equal those of the npm package that NOTICE names |
| Town names | GeoNames, CC BY 4.0 | By NOTICE; the data was not downloaded again |
| Icons | lucide-react, ISC | Yes |
| Marks of GitHub, Google and Bitbucket | their owners' | See below |
| PixelRoll's mark | drawn for it, says NOTICE | Cannot be traced further |
| **A face**, `apps/photos-worker/src/ai/samples.ts` | noted as NASA's portrait of Eileen Collins, S99-01418 | **Not confirmed**: NASA's image search does not find that number |
| `tests/photos-worker/e2e/photo.jpg` | made with ffmpeg | Yes |

## Immich

- Five data files are derived from Immich's API description and app, with their headers and NOTICE entries. The attribution check passes.
- No comment in the code says that a function was taken from Immich. That is no proof. The gateway was written to behave as Immich's server does, by agents that had read its API description and its app's code (#73 says so), so parts may be close to it.
- If something is, the licence allows it: both are AGPL-3.0. What would be missing is the header and the NOTICE entry.
- **Not done:** comparing the two. Reading Immich's repository was not permitted to the session that made this review.

## Names and marks

- "Immich" is a [registered trademark of FUTO Holdings](https://trademark.justia.com/owners/futo-holdings-inc-5533362). PixelRoll uses it in plain text for what it works with, never as its own name, and shows no Immich logo. The landing page, the Apps page, README and NOTICE say that there is no affiliation. No published rules for its use by others were found.
- "Immich servers", for servers that PixelRoll itself runs, is the one use that could be read as Immich's own product.
- [Google's rules](https://developers.google.com/identity/branding-guidelines) allow "Continue with Google" with its G in the standard colours. Whether our button follows them in every detail was not checked. Nor were the rules of GitHub and Bitbucket.
- "PixelRoll" itself: Google claims "Pixel". The mobile epic has that as its risk PXN-F.

## For the owner

1. **A lawyer's look** at this page, before a first release of the agent or any promotion. Risk PXO-A.
2. **The code PixelRoll started from.** NOTICE says it was made from Sourceplane's "cirrus" baseline. Nothing here says under which terms. If Sourceplane is not you, get its written consent to AGPL-3.0.
3. **The face.** [NASA's guidelines](https://www.nasa.gov/nasa-brand-center/images-and-media/) warn that a recognisable former astronaut may have rights of their own where a picture is used commercially. PixelRoll sends it to whichever AI service a person connects, and a test file holds what a model made of it. Recommended: replace it with a drawn or generated face that the models still find.
4. **Compare the gateway with Immich**: allow a session to read `immich-app/immich`, and have it look for passages that need a header.
5. **The name "Immich servers"**: keep it, or say "servers for the Immich app". Asking FUTO would settle it.
6. **Who holds the copyright.** NOTICE says "The PixelRoll authors", and most of the code was written with AI. Contributors keep their rights and license under AGPL-3.0, so another licence later would need everyone's consent. If you may want one, that needs an agreement with contributors before there are any.
