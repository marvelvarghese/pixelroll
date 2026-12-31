# pixelroll-redesign: risks and open questions

Each entry is a letter, a title, and a state: **RISK** (open, with a mitigation), **RESOLVED** (decided; say what and why), **ACCEPTED** (a cost we carry knowingly), **SETTLED** (decided for now; revisit on a stated cadence).

## PXD-A: Which look (RESOLVED)
The owner chose The wall on 2026-12-23. Its values are in `design.md` §2.2.

## PXD-B: Naming services that were not tried on real accounts (RISK)
The landing page lists what the adapters support. The storage hub's status says that checks on real Google Drive, Dropbox, OneDrive, Box, pCloud, R2 and B2 accounts are still open, and that the services one signs in to need keys that only the owner can register. A visitor who signs up for Google Drive and finds it is not set up has been misled. **Mitigation:** the owner decided on 2026-12-23 to name all that is supported. The page says "works with" by naming them, never "tested", and that we are not affiliated. The names are one constant, held to the manifests by a unit test; the five drives without the owner's app registration (Google Drive, Dropbox, OneDrive, Box, pCloud) came off it on 2026-12-23, when the owner chose to leave the registrations for now. The test allows exactly these five to be missing, by name; each goes back with its name in the list and out of the test.

## PXD-C: Other branches add pages meanwhile (RISK, mitigated)
PXM, PXG and PXK build pages against today's components. Names and props stay, and before review their branches are merged into a scratch copy, built and looked at.

## PXD-D: Photos for the landing page (RESOLVED)
All 22 are from the Carol M. Highsmith Archive of the Library of Congress, which states "No known restrictions on publication". Each stands in NOTICE with its address there. The Unsplash photos of the mock-ups are not in the repository.

## PXD-E: A flash of the landing page for people who are signed in (RISK, mitigated)
The server cannot see the session. The script that looks for it runs before the first paint, and a browser test records that nothing of the page was painted.

## PXD-F: Home hides a failure (RISK, mitigated)
A page that sums up can say "all is well" when it does not know. The order of `design.md` §5.3 puts "not known" first, and unit tests cover null for each part.

## PXD-G: The Free plan and "free" (SETTLED)
The page says that PixelRoll is free software, which is about its licence, and says nothing about prices. Revisit when the owner decides on prices.

## PXD-H: Skipped steps are remembered per browser (ACCEPTED)
Storing them for the person would need an API. The cost is that they show again on another device.

## PXD-I: Plans that sell what the product does not have (OPEN, the owner's)
The billing catalog comes from the baseline: Pro, Business and Enterprise differ in projects, custom domains, organizations and support, of which PixelRoll has none for sale. Under the Solo profile the pages for choosing a plan show only what is true, the number of people, with the catalog's prices as they are. What the paid plans are for, and what they cost, is the owner's to decide.

## PXD-J: Locked photos on a computer that others use (OPEN, the owner's)
On a phone, Locked opens with the phone's own lock. On the website whoever sits at a computer that is signed in can open it, as they can today. PXD-20 closes it again after ten minutes and says what locking does. Asking for a code by email each time, or for a passkey, needs work on sign-in and is a decision of its own.

## PXD-K: Two walls that grow apart (RISK)
Three programs draw the same design. **Mitigation:** names, order and sizes come from `look.md`, and a test on the website holds the list of settings.
