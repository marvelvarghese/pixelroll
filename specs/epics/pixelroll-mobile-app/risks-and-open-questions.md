# pixelroll-mobile-app: risks and open questions

Each entry is a letter, a title, and a state: **OPEN** (the owner's to decide), **RISK** (open, with a mitigation), **ACCEPTED** (a cost we carry knowingly), **SETTLED** (decided for now).

## PXN-A: From Immich's app, or our own (OPEN, the owner's)
`design.md` §1. B is recommended. Nothing rules out either on the Play Store. The iPhone is what speaks most against A.

## PXN-B: What the owner has to do (OPEN, the owner's)
Nothing here was done or started.

| What | When | Note |
|---|---|---|
| Choose A or B | now | |
| A Google Play developer account, 25 US dollars once | before PXN-4 | Personal: quick, shows your legal name, needs the closed test. Organisation: needs a registered organisation and a D-U-N-S number, and the closed test is not asked |
| Twelve people with Android phones who stay in the test for 14 days | before PXN-4 | Personal account only |
| An Android phone | from PXN-9 | A personal account needs one to be verified, too |
| A name and an address for support, and a privacy policy to stand behind | before PXN-4 | We draft it |
| The signing keys | before PXN-4 | Made with you, never in the repository |
| A domain | before PXN-4, better before PXN-6 | Links that open the app are tied to it, and changing it later signs people out of that way back |
| A permission for app stores in the licence | before others contribute to the app | Only for B and the iPhone |
| Storage connected on stage | before PXN-8 is done | No large file has been sent to a real account yet (PXU) |
| An Apple developer account and a Mac | with the iPhone | Not now |

## PXN-C: The upload API was never used with a real storage account (RISK)
`pixelroll-large-uploads` is live, and its checks on real accounts are open. The app would be the first to rely on it daily. **Mitigation:** those checks for R2 and Google Drive come before PXN-8 is done.

## PXN-D: Phones that stop background work (RISK)
Samsung, Xiaomi and others stop apps harder than Android asks. Nobody can promise a time. **Mitigation:** short runs that lose nothing, the charger, "Back up now", and saying when it last ran.

## PXN-E: Play refuses the photo permission or the service (RISK)
Backup is not named in Play's text about photos as gallery apps are, although it fits "managing all of users' photos". **Mitigation:** the declaration is written and an internal build is submitted early in PXN-4. Without the permission there would be no automatic backup, and so no app.

## PXN-F: The word "Pixel" (RISK, the owner's to weigh)
Google sells phones named Pixel and runs the store. No app named PixelRoll was found on Play, and many others have "Pixel" in their names. No trademark register was searched. **Mitigation:** the listing never suggests Google; a search of the registers before money is spent on the name.

## PXN-G: Deleting an account that others share (RISK)
An owner's workspace may hold libraries of a family. **Mitigation:** PXN-1 asks for a new owner first, or says that the workspace ends with the account and for whom. Files on people's own storage are never deleted by it.

## PXN-H: An app that says "safe" too early (RISK, mitigated)
People delete originals on the strength of it. **Mitigation:** `design.md` §2.2, and freeing up space is not in the first version.

## PXN-I: Two apps on one phone (ACCEPTED)
Someone may run Immich's app and ours. The same file is one photo, by its checksum, so it costs time and data but makes no doubles.

## PXN-J: Expo or Flutter (SETTLED)
Expo with a Kotlin module, `design.md` §5.1. Looked at again at the end of PXN-5, with the wall of 50,000 photos as the measure.

## PXN-K: Phones that signed in before (RISK)
Longer sessions make a lost phone worse. **Mitigation:** a phone is listed by name and can be ended at once, a session that is not used for 60 days ends, and only phones get one.
