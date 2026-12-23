# Encrypted libraries

A library can be encrypted in people's own apps, so that neither PixelRoll nor the services it is stored on can see the photos. `src/photo-encryption.ts` does it, with Web Crypto only.

**Not offered yet.** The server refuses to make a library encrypted (`feature_off`) until people from outside have reviewed how this is put together. `photos.current()` says whether it does (`encryptedLibraries`; missing means no). Libraries that are encrypted already work either way.

## What is lost with the key

**If you lose both the passphrase and the recovery key, your photos are gone.** Nobody can bring them back: not PixelRoll, not Google or whoever stores the files. There is no reset. Every copy on every service is still there and none of them can be opened.

So, when a library is encrypted, the app must:

1. show the recovery key and have it printed or written down, and
2. have the person type it in again, and check it with `openWithRecoveryKey(typed, kept)`, before the first photo is uploaded.

Only then may it send `recoveryKeySaved: true`. The server encrypts no library without that, and answers `consent_required`.

The recovery key is the library's key itself. Whoever finds the paper can read every photo, also after the passphrase was changed. It belongs where you would keep a passport.

| You still have | You can |
|---|---|
| the passphrase | open the library on any device |
| the recovery key | open the library on any device, and give it a new passphrase |
| the recovery key and the files, but no PixelRoll | read every photo with `decrypt-photos.mjs`, which needs only Node. Download everything in PixelRoll's folder on each service, `.photos/` too: photos that are kept in pieces are there, and the script puts them together |
| neither | nothing |

A forgotten passphrase is therefore no loss while the recovery key is there. A new passphrase does not change the recovery key, and changes no file.

## What PixelRoll still knows

That there is a photo; when it was taken; whether it is a photo or a video, its size in pixels, its length and how large the file is; whose it is; and what people do with it in PixelRoll: albums, tags, favourites, a date or place corrected by hand. What a person types into those is not encrypted.

What it does not know: the picture, its thumbnail and preview, its name, its file type, the camera, the place and everything else in the file (EXIF). Those leave the app only encrypted.

Three checksums are kept, and none is of the photo itself: a tag made with the library's key, by which the same photo is known if it is added twice; and the SHA-256 and the service's own checksum of the encrypted file. Someone who has the original cannot tell from them that it is here.

The services the files are stored on see their size, when they were written, and their path: `2026/12/<id>.pxe`, with the year and month the photo was taken.

## What does not work for an encrypted library

- Search by what is in the file, the map, memories of a place, faces and other AI: they need to read the photo.
- Shared links, and the Immich apps: whoever opens those has no key. In a shared album, encrypted photos are left out of its link.
- Thumbnails on the server. The app makes and encrypts them (`browserStills`). A photo it cannot open, such as a RAW file, shows as an icon.
- Replacing a photo's file. Add the new one and delete the old.
- Encrypting a library that has photos already: they would still be readable on your storage. Make a new library and move them.

Someone else in the library needs its passphrase from you. Taking them out of the library does not take back what they know: they could still read files they can get at on the storage. A new passphrase does not shut them out either, if they kept the old one and what the server gave them with it: it wraps the same key.

## How it is made

- The library's key is 32 random bytes. PBKDF2 (SHA-256, 600,000 rounds) makes a key of the passphrase, which wraps the library's key with AES-256-GCM. The server keeps only that.
- Files are Tink's streaming AEAD, `AES256_GCM_HKDF_1MB`, after a header of 40 bytes that is authenticated with them. A changed, swapped or shortened file is refused, and a video can be read from the middle.
- The server takes nothing into an encrypted library that has not that header and exactly the size it should have, and refuses a request that holds a passphrase or a bare key.

## What a server that cheats could still do

The files cannot be read or changed by it. But:

- It could say that the library is **not encrypted**, so that an app sends the next photo as it is. An app must remember on the device that a library is encrypted, and never upload to it any other way on the server's word alone. There is one honest case: turning encryption on was cut off while a photo came in, and the library was then not encrypted after all. An app cannot tell the two apart, so it stops, tells the owner, and uploads in the clear only if they say so.
- It could give out **another library's key** in place of this one's, if both have the same passphrase; the other library's members could then read new photos. Remember the `keyId` on the device and give it to `openWithPassphrase`, and use a passphrase for one library only.
- It could withhold photos, or show an old one for a date.

And an app that was itself tampered with could give the key away: the encryption is as trustworthy as the app that does it.
