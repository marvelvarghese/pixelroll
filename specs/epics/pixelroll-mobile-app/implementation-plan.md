# pixelroll-mobile-app: implementation plan

Twenty-six tasks, the last nine added on 2026-12-31. They are larger than they look: PXN-12 and PXN-15 will be several pull requests each. The first plan said thirteen for an app of our own; that was for a thin first version, before everything Google Photos and Immich do was asked for.

Contracts are in `tasks/`, for the tasks up to the first release and the ones the server needs. The others get theirs when they start.

## PXN0: the spec
**Done when** the owner has seen the design.

## PXN1: it backs up
- PXN-1: The project, its checks and a first APK
- PXN-5: The backup, and the proof of it
- PXN-8: Connecting storage

**Done when** a 1 GB video arrives whole from a phone with the app closed, through cuts and a restart, and a new photo arrives by itself.

## PXN2: the first release
- PXN-2: Deleting an account (server and web; first in line for its own pull request)
- PXN-3: Sessions for phones, and the way back from Google and GitHub (server)
- PXN-6: The wall
- PXN-7: Signing in
- PXN-9: Viewing
- PXN-10: What is safe

**Done when** everything marked First in `features.md` works on real phones.

## PXN3: together
- PXN-11: Albums, selecting many, archive, trash
- PXN-12: Sharing, people and links, with terms, reporting and blocking (server, web and app)
- PXN-13: Free up space
- PXN-14: Search, map, places, memories
- PXN-15: The rest of Settings
- PXN-16: Changing photos

**Done when** everything marked Next is there.

## PXN4: Google Play
- PXN-4: The rules (runs from the start; `play-compliance.md`)
- PXN-17: Real phones and the closed test

**Done when** the checklist has no "to do", and anyone can install it.

## PXN5: as easy as the iPhone's
One design for both phones (`look.md`), and what the owner found on trying it.

- PXN-18: The wall, the photo and the pages in the new look
- PXN-19: The topmost photos can be reached
- PXN-20: Sort by
- PXN-21: The card from the left
- PXN-22: Search is one button that grows into its box
- PXN-23: PixelRoll's own rows in the share drawer **(comes after PXN-12, which brings links and shared albums to the app)**
- PXN-24: The Locked folder
- PXN-25: Search and places on the phone
- PXN-26: All settings are there **(goes with PXN-15, whose list this completes)**

**Done when** it was tried on a real phone beside an iPhone.

## Order
PXN-1, then PXN-5 and PXN-6 with their numbers, then the rest of the first release. PXN-2 and PXN-3 touch no app code and can go at any time. The closed test takes 14 days that no work shortens, so the account and the twelve people are worth arranging early.
