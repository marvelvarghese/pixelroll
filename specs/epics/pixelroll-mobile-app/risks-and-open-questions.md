# pixelroll-mobile-app: risks and open questions

Each entry is a letter, a title, and a state: **OPEN** (the owner's to decide), **RISK** (open, with a mitigation), **RESOLVED** (decided; say what and why), **ACCEPTED** (a cost we carry knowingly).

## PXN-A: From Immich's app, or our own (RESOLVED)
Our own, native, Android first. The owner decided on 2026-12-23.

## PXN-B: What the owner has to do (OPEN, the owner's)
Nothing here was done or started.

| What | When |
|---|---|
| **Name and permanent id: decide**, with a trademark opinion (PXN-F). "PixelRoll" stays for now (2026-12-23); `app.pixelroll.android` is for debug builds only | before anything goes to the store |
| The three questions in `sign-in-and-accounts.md` §5 | before PXN-2 is built |
| A Google Play account, 25 US dollars once. Personal: shows the legal name to everyone, and needs twelve people for 14 days. Organisation: a D-U-N-S number, no such test; Google points businesses there | before PXN-17 |
| An Android phone | now would help: nothing was tried on a real one |
| The signing key | PXN-17; never in the repository |
| A domain: links that open the app are tied to it | before PXN-3 |
| Privacy policy, terms, and who acts on reports | drafts come with PXN-4 and PXN-12 |
| Storage connected on stage | before the first release |

## PXN-C: The licence of the app's code (OPEN, the owner's)
The repository is AGPL-3.0, and so is this code today. On Google Play that is fine. For Apple's App Store the owner, as its only author, can add a permission. That is simple until somebody else contributes to `apps/android`, and hard after. **Proposed:** AGPL-3.0 with an added permission for app stores (section 7), decided before outside contributions are taken.

## PXN-D: Phones that stop background work (RISK)
Samsung, Xiaomi, Oppo, OnePlus, Huawei and Honor stop apps harder than Android asks (`research.md` C). **Mitigation:** short runs that lose nothing, the charger, "Back up now", the time of the last run, and what to change after two days without one.

## PXN-E: The upload API was never used with a real storage account (RISK)
Its checks on real accounts are open (`pixelroll-large-uploads`). The app would be the first to use it daily. **Mitigation:** R2 is tried with the owner's bucket before the first release.

## PXN-F: The word "Pixel" (RISK, the owner's to weigh)
It is on Google's list of trademarks, for phones among others, and Google's brand rules say not to use its marks in a product's name. Google also runs the store. "Pixel" is an ordinary word for pictures too, and many apps on Play have it. We found no app named PixelRoll there, and searched no register. **Mitigation:** a trademark opinion before money is spent; the name comes from one place in the app, so changing it is cheap until the first release.

## PXN-G: Deleting an account that others share (RISK)
**Mitigation:** a workspace with others in it is handed over first, or ends after a warning that names it. Files in people's own storage are never deleted without a choice of their own.

## PXN-H: An app that says "safe" too early (RISK, mitigated)
People delete originals on the strength of it. `design.md` §3.3 has the rule and a test holds it; PXN-13 asks the server again right before anything goes.

## PXN-I: Two apps on one phone (ACCEPTED)
Someone may run Immich's app and ours. The same file is one photo, by its checksum.

## PXN-J: Everything Google Photos does (RISK)
It is the work of many people over many years. **Mitigation:** `features.md` says for each what comes when. The first release is small, and what it has works.

## PXN-L: Stage protects nobody's photos (RISK)
Stage gives the login code in its answer, so whoever knows an address can sign in with it. Prod cannot be signed in to yet: its emails come from a domain that is not registered, and neither Google nor GitHub is on. **Mitigation:** a debug build says "Test version: use test photos only" on its first page and in Settings. Real photos wait for a way to sign in on prod.

## PXN-M: Before accounts can be deleted on prod (OPEN)
- Mail has to be delivered there: the code goes by mail.
- The owner decides: does the subscription end with or without a refund, and can a deletion be undone for some days (and then: how).
- The last mail has to say that access keys (R2, S3, Azure, WebDAV), and what was given at OneDrive and pCloud, end only where they were made.
- A whole deletion has not been seen on real D1 with real storage, a real grant and a real subscription. It needs a second test account on stage, which waits for the owner.
- A deletion that is stuck is a number in `/health` and a line in the log. There is no admin page for it.
