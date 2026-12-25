# pixelroll-mobile-app: features

What Google Photos and Immich's app do, whether PixelRoll's server and web app have it, and when the phone app gets it. **First**: the first release. **Next**: the one after. **Later**. **Not**. **P**: paused by the owner. **Built**: in the app now, in a first form; what was tried of it is in `IMPLEMENTATION-STATUS.md`.

GP: Google Photos. IM: Immich's app. The columns were filled from use and public feature lists, not from a test of each on 2026-12-23. "Server" is this repository at 1ef8e86; "Web" is `orun/PXD-redesign`.

## Backup
| | GP | IM | Server | Web | Phone app |
|---|---|---|---|---|---|
| By itself, with the app closed | yes | yes | yes | – | Built |
| Long videos, in pieces, going on after a cut | yes | no | yes | yes | Built |
| Straight to the person's own storage | no | no | yes | yes | Built |
| Choosing folders | yes | yes | yes | – | Built |
| Wi-Fi only; only while charging | yes | yes | – | – | Built |
| Back up now | yes | yes | – | – | Built |
| What waits, and why | partly | partly | yes | yes | Built |
| Free up space, only of what is proven safe | yes | yes | yes | – | Built |
| Two accounts on one phone | yes | no | yes | yes | Later |

## Looking
| | GP | IM | Server | Web | Phone app |
|---|---|---|---|---|---|
| Wall by day, phone and library together | yes | yes | yes | yes | Built |
| Two fingers for size; a handle through the years | yes | yes | – | partly | Built |
| Without a network | partly | yes | yes | no | Built |
| Zoom, swipe, videos | yes | yes | yes | yes | Built |
| Favourites, trash | yes | yes | yes | yes | Built |
| Selecting many | yes | yes | yes | yes | Built |
| Live and motion photos | yes | yes | yes | yes | Built |
| Details: camera, place, copies | yes | yes | yes | yes | Built |
| Archive, locked folder | yes | yes | yes | yes | Archive built; locked folder Next |
| Stacks | yes | yes | yes | yes | Built |
| Memories | yes | yes | yes | yes | Next |
| Tags, folders | no | partly | yes | partly | Later |
| Casting to a television | yes | yes | no | no | Later |
| Widgets | yes | yes | – | – | Later |
| 360° pictures | yes | no | no | no | Later |

## Albums and people
| | GP | IM | Server | Web | Phone app |
|---|---|---|---|---|---|
| Albums | yes | yes | yes | yes | Built; not shared ones |
| Shared albums, comments, likes | yes | yes | yes | yes | Next |
| Links, with password and end | yes | yes | yes | yes | Next |
| A partner's photos among mine | yes | yes | yes | yes | Next |
| Reporting and blocking | yes | no | **no** | **no** | with sharing |
| Collages, films, photo books | yes | no | no | no | Later; books not |

## Finding
| | GP | IM | Server | Web | Phone app |
|---|---|---|---|---|---|
| By name, date, place, camera, kind, favourites | yes | yes | yes | yes | Built |
| By tag; in no album | no | yes | yes | yes | Built |
| Map | yes | yes | the points only | no | Later: the owner decides where its pictures come from |
| By what is in the picture | yes | yes | yes, off | off | P |
| People by their faces | yes | yes | yes, needs an AI service | partly | Later |
| Text in pictures | yes | yes | yes, needs an AI service | partly | Later |

## Changing
| | GP | IM | Server | Web | Phone app |
|---|---|---|---|---|---|
| Date, place, description | yes | yes | yes | yes | Built |
| Crop, turn, light, filters | yes | partly | no | no | Later: the phone makes a new file, the original stays |
| Edits made by AI | yes | no | no | no | Not |

## PixelRoll itself
| | GP | IM | Server | Web | Phone app |
|---|---|---|---|---|---|
| Connect storage: R2 step by step | – | – | yes | yes | Built |
| B2, S3, WebDAV and others with keys | – | – | yes | yes | Next |
| Google Drive, Dropbox, OneDrive and others | – | – | needs the owner's registration | same | "Not available yet" |
| Storage list, trouble, how full | – | – | yes | yes | Built |
| Pause, empty, remove, limits; copies and transfers | – | – | yes | yes | Next |
| Policies and pools | – | – | yes | yes | Later |
| People and invitations | – | – | yes | yes | Next |
| Libraries and who sees them | – | yes | yes | yes | Next |
| Encrypted libraries, locks | – | – | off; yes | hidden; yes | hidden; Later |
| Import, computers at home, AI services | – | – | yes | yes | Later |
| Immich servers and app passwords | – | – | yes | yes | Later |
| Signed-in phones | yes | yes | yes | yes | Built |
| Deleting the account | yes | – | yes, off on prod | yes, off on prod | Built: leads to the web page |
| Plan | yes | – | yes | yes | Shown, never sold or linked |

## What our app can do better
From what people complain about (`research.md`), most wanted first.

| | Use | Effort | Server |
|---|---|---|---|
| 1. A backup that runs, and says when a phone stops it | the most frequent complaint about every app | large; most is built | none |
| 2. Long videos that go on where they stopped | "Completely unusable without chunk uploads" (a review of Immich's app, 2026-12-18) | built | there |
| 3. One plain answer: safe, on its way, or only here | counts that stick or mislead | small; built | there |
| 4. Free up space that asks the server about each photo first | fear of losing something | medium | there |
| 5. Never the same photo twice, and no endless tries | loops and doubles | built | there |
| 6. New photos within a minute or two | asked for by the owner | built; not to be promised | none |
| 7. Kept as it was, place and all | noticed years later | built | there |
| 8. Two copies on two services | nobody else has it | shown in the app | there |

## For the web later
Not built here: one field to paste a storage's keys into; reporting and blocking; what a phone still has to send.
