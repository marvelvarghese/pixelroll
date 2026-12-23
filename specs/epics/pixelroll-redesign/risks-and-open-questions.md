# pixelroll-redesign: risks and open questions

Each entry is a letter, a title, and a state: **RISK** (open, with a mitigation), **RESOLVED** (decided; say what and why), **ACCEPTED** (a cost we carry knowingly), **SETTLED** (decided for now; revisit on a stated cadence).

## PXD-A: Which look (OPEN, the owner's)
Three directions are drawn as working pages. The choice and its reason go into `design.md` §2.

## PXD-B: Naming services that were not tried on real accounts (RISK)
The landing page lists what the adapters support. The storage hub's status says that checks on real Google Drive, Dropbox, OneDrive, Box, pCloud, R2 and B2 accounts are still open, and that the services one signs in to need keys that only the owner can register. A visitor who signs up for Google Drive and finds it is not set up has been misled. **Mitigation:** the list on the page is one constant, and before prod it holds only services the owner has confirmed on that deployment.

## PXD-C: Other branches add pages meanwhile (RISK, mitigated)
PXM, PXG and PXK build pages against today's components. Names and props stay, and before review their branches are merged into a scratch copy, built and looked at.

## PXD-D: Photos for the landing page (OPEN)
The mock-ups use photos from Unsplash. Its licence allows this use, but it is not a free-software licence, and this repository is AGPL. Before the page ships each picture is either in the public domain (CC0) or our own, and stands in NOTICE with its source.

## PXD-E: A flash of the landing page for people who are signed in (RISK, mitigated)
The server cannot see the session. The script that looks for it runs before the first paint, and a browser test records that nothing of the page was painted.

## PXD-F: Home hides a failure (RISK, mitigated)
A page that sums up can say "all is well" when it does not know. The order of `design.md` §5.3 puts "not known" first, and unit tests cover null for each part.

## PXD-G: The Free plan and "free" (SETTLED)
The page says that PixelRoll is free software, which is about its licence, and says nothing about prices. Revisit when the owner decides on prices.

## PXD-H: Skipped steps are remembered per browser (ACCEPTED)
Storing them for the person would need an API. The cost is that they show again on another device.
