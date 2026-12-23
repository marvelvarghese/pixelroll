# pixelroll-mobile-app: implementation plan

Tasks PXN-1 to PXN-4 are the same whichever way is chosen. PXN-5 to PXN-13 are **B**, and their contracts say so in `gates`. If the owner chooses **A**, they are replaced by the five tasks at the end. Contracts are in `tasks/`.

## PXN0: the spec
This doc set, thirteen contracts and a sketch of three screens.

**Done when**
- the owner has chosen A or B, and PXN-A says which

## PXN1: the server is ready
**Tasks**
- PXN-1: Deleting an account
- PXN-2: Sessions for phones

**Done when**
- on stage, a person deletes their account in the console, and signing in again finds nothing of it
- a phone's session is still good after 60 days of use (tested with a moved clock), and ends at once when it is ended in the console

## PXN2: it backs up (B)
**Tasks**
- PXN-5: The app, its look and its checks
- PXN-6: Signing in on the phone
- PXN-7: Folders and what is new in them
- PXN-8: Sending in pieces
- PXN-9: Backup by itself, and now

**Done when**
- a 4 GB video goes from a phone to a real bucket, with the network cut, the app stopped and the phone restarted on the way, and is identical byte for byte
- new photos arrive overnight without anyone opening the app

## PXN3: it shows (B)
**Tasks**
- PXN-10: A copy of the library on the phone
- PXN-11: The timeline
- PXN-12: Viewing
- PXN-13: What is safe

**Done when**
- 50,000 photos scroll without a stutter on a phone of the middle range
- without a network, everything seen before is still there
- each case of `design.md` §2.2 has a test, "could not be checked" included

## PXN4: the Play Store
**Tasks**
- PXN-3: On real phones
- PXN-4: The listing and the closed test

**Done when**
- the closed test has run as Play asks, and the app can be installed by anyone

## If the owner chooses A
Contracts are written then, as PXN-5 to PXN-9. They would be:

| | Task | Instead of |
|---|---|---|
| 1 | A repository from Immich's app: no name, logo or address of Immich's in it, notices kept, permissions cut, its checks running | PXN-5 |
| 2 | The look | PXN-5 |
| 3 | PixelRoll's sign-in, giving a session for the gateway and one for our API | PXN-6 |
| 4 | Sending in pieces, in the foreground and in the background | PXN-8, PXN-9 |
| 5 | What is safe, and out with what PixelRoll does not serve | PXN-13 |

PXN-7, PXN-10, PXN-11 and PXN-12 fall away. A standing task comes instead: for each Immich release, merge or leave out.

## Sequencing note
PXN-1 and PXN-2 can start without the choice. In B, PXN-8 comes as early as it can, because it is what the app is for, and does not wait for the pages. PXN-3 runs along from PXN-9 on. The closed test takes 14 days that no work shortens, so the owner's account and the twelve people are worth arranging early.
