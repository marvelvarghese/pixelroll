# pixelroll-mobile-app: Google Play's rules

Read on 2026-12-23, from Google's pages (the Developer Program Policy in force since 9 December 2026). `PC/n` is `https://support.google.com/googleplay/android-developer/answer/n`; `DAC/` is `https://developer.android.com/`. **Meeting all of this does not promise that Google's review passes.** Texts of a legal kind are drafts for the owner. Read the pages again before the listing is sent in.

State: **met** in the code, **to do** with its task, **owner**.

## Permissions
| Rule | How | Proof | State |
|---|---|---|---|
| Seeing all photos only where that is the app's core, with a declaration (PC/14115180, PC/9888170) | Backing up and showing all photos is the app | the declaration's text | to do, PXN-4 |
| It works with only some photos allowed, or none | "Only the photos you picked are backed up", with a way to allow all; the library is there without | `Phone.access`, `Backups.kt` | met for some; to do: adding single photos with Android's picker |
| Said in the app right before asking, and agreed to, when data is collected in the background (PC/10144311, PC/11150561) | What goes where, the place included, by itself and with the app closed; "Agree" or "Not now" | `needs_photos` in `strings.xml`, `FirstBackup` | met; the wording is the owner's to approve |
| No access to all files (PC/10467955) | not asked for | `scripts/check.mjs` | met |
| The place in photos (`ACCESS_MEDIA_LOCATION`, DAC/training/data-storage/shared/media) | asked for with the photos | same | met |
| Notifications when needed | asked for at the first "Back up now"; without them it runs all the same | `BackupPage` | met |
| The phone's own location | never asked for | same | met |
| Deleting without asking each time (`MANAGE_MEDIA`) | not asked for; Android asks | same | met, also when space is freed: Android asks, once for many files |

## Working in the background
| Rule | How | Proof | State |
|---|---|---|---|
| No foreground service for an automatic backup: Google names "daily auto backup of all new photos" as what it is not for (PC/13392821, PC/16559646) | WorkManager and its limits | `Backup.kt` | met |
| Transfers started by a person only: "Don't initiate transfers automatically" (PC/16559646) | only "Back up now" | `BackUpNow.kt` | met |
| Each service type is declared, with a video | none is declared from Android 14 on, so there is nothing to declare | merged manifest | met; PXN-4 looks at it in Play's console |
| No exact alarms (PC/16558241) | none | list of permissions | met |
| No direct request to be left out of battery saving, unless the core function needs it (DAC/training/monitoring-device-state/doze-standby) | a way to the app's settings page. "New photo management" is among Google's examples, so asking could be argued; we do not | same | met |

**What is left of "instant":** a trigger on the phone's list of photos and expedited work. Usually seconds to two minutes, not promised anywhere.

## The package
| Rule | How | Proof | State |
|---|---|---|---|
| Target API 36 for new apps since 31 August 2026 (PC/11926878) | 36 | CI | met |
| 64 bits; pages of 16 KB, refused from 1 February 2027 (DAC/guide/practices/page-sizes) | no native code of ours; the libraries' is checked | CI | met when CI has run |
| App bundle and Play App Signing (PC/9842756) | | | owner: the key; to do, PXN-4 |
| From 15 February 2027: limits on memory, and code shrinking (PC/18852573) | R8 is on for releases; memory is measured | `device.mjs wall` | to do: measure on phones |
| Storage in the home network needs a declaration from 25 August 2027 with target API 37 | the app does not reach into a home network | | met |

## Accounts and data
| Rule | How | Proof | State |
|---|---|---|---|
| Deleting the account in the app and on the web, with the data (PC/13327111, PC/10144311) | PixelRoll cannot do it today | | **to do, PXN-2** |
| Said clearly: photos in the person's own storage are theirs, and stay unless they choose otherwise | in PXN-2 | | to do |
| Privacy policy: public, in the app too (PC/10144311) | | | to do, PXN-4; owner |
| Data safety form (PC/10787469) | draft below | | to do, PXN-4; owner |
| Few libraries, each answered for (PC/13323374) | AndroidX, Compose, WorkManager, OkHttp, Coil, kotlinx. None sends anything by itself | `libs.versions.toml` | met |

**Draft of the data safety form.** Collected: email address, name, user id; photos; videos; precise location, where a photo holds one; file names; comments and album titles once there is sharing; an id for this installation. Not collected: contacts, the phone's location, usage, crashes, advertising ids. Encrypted on the way. Can be deleted (with PXN-2). Shared: no, because a file goes to a storage the person connected and agreed to. That last answer is our reading of the page.

## What people share
| Rule | How | State |
|---|---|---|
| It applies to family albums, comments and links: what some others can see (PC/9876937) | | |
| Terms are accepted before; content and people can be reported, people blocked, in the app; somebody acts on it | The app has no sharing until this is there | to do, PXN-12; owner: the terms, and who acts |
| Abuse of children is forbidden and reported (PC/9878809) | in the terms | owner |
| The child safety standards for social apps (PC/14747720) | listed under Photography | owner |

## The rest
| Rule | How | State |
|---|---|---|
| Nothing sold, and no link that ends at a checkout, from help and privacy pages neither (PC/10281818, PC/9858738) | the app names a plan at most | met; to do: pages it opens must not lead to prices |
| Not to be taken for another's app (PC/9888374, PC/9888072) | own name, icon, colours, words; `check.mjs` refuses two names in the app | met in the app; to do in the listing |
| **"Pixel" is on Google's list of trademarks**, and its brand rules say not to put its marks into a product's name (about.google/brand-resource-center) | an opinion on the name before money is spent on it | **owner**, PXN-F |
| **Blocker:** a release needs a server where nobody gets another's code. Stage is not one, and prod cannot be signed in to yet (PXN-L) | a release does not build without `-PreleaseServer`, and refuses stage | **owner**, PXN-17 |
| Texts made by AI can be reported (PC/14094294) | none in the first release | later, with AI services |
| Age: for adults, not aimed at children (PC/9867159); content rating (PC/9898843); no ads (PC/9859455) | | owner, PXN-4 |
| Reviewers get in without a code by email, and see everything (PC/10788890) | an account for them, with a storage and sample photos | to do, PXN-4 |
| A new personal account: 12 people for 14 days in a closed test (PC/14151465), and a real Android phone. An organisation: a D-U-N-S number, no such test | confirmed | owner |

## Safe by build
| | Proof | State |
|---|---|---|
| Only HTTPS | `network.xml`, and `Api` refuses another address | met |
| The session in the Keystore; nothing in the phone's own backup | `Prefs`, manifest, `no_backup.xml` | met |
| Nothing logged | `check.mjs` | met |
| No secret in the package | there is none to have | met |
| No screenshot where a key may be on the page | `R2Page` | met |

## Not read
Play Console's own forms, which need an account. No rule of Play about `MANAGE_MEDIA` or `ACCESS_MEDIA_LOCATION` was found, which does not mean that nobody asks.
