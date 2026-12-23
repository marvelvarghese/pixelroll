# Encrypted libraries

A library can be encrypted in people's own apps, so that neither PixelRoll nor the services it is stored on can see the photos. `src/photo-encryption.ts` does it, with Web Crypto only.

## What is lost with the key

**If you lose both the passphrase and the recovery key, your photos are gone.** Nobody can bring them back: not PixelRoll, not Google or whoever stores the files. There is no reset. Every copy on every service is still there and none of them can be opened.

So, when a library is encrypted, the app must:

1. show the recovery key and have it printed or written down, and
2. have the person type it in again, and check it with `openWithRecoveryKey(typed, kept)`, before the first photo is uploaded.

The recovery key is the library's key itself. Whoever finds the paper can read every photo, also after the passphrase was changed. It belongs where you would keep a passport.

| You still have | You can |
|---|---|
| the passphrase | open the library on any device |
| the recovery key | open the library on any device, and give it a new passphrase |
| the recovery key and the files, but no PixelRoll | read every photo with `decrypt-photos.mjs`, which needs only Node |
| neither | nothing |

A forgotten passphrase is therefore no loss while the recovery key is there. A new passphrase does not change the recovery key, and changes no file.

## What PixelRoll still knows

That there is a photo; when it was taken; whether it is a photo or a video, its size in pixels, its length and how large the file is; whose it is; and what people do with it in PixelRoll: albums, tags, favourites, a date or place corrected by hand. What a person types into those is not encrypted.

What it does not know: the picture, its name, its file type, the camera, the place in the file.

## What does not work for an encrypted library

- Search by what is in the file, the map, memories of a place, faces and other AI: they need to read the photo.
- Shared links, and the Immich apps: whoever opens those has no key. In a shared album, encrypted photos are left out of its link.
- Thumbnails on the server. The app makes and encrypts them (`browserStills`). A photo it cannot open, such as a RAW file, shows as an icon.
- Replacing a photo's file. Add the new one and delete the old.
- Encrypting a library that has photos already: they would still be readable on your storage. Make a new library and move them.

Someone else in the library needs its passphrase from you. Taking them out of the library does not take back what they know: they could still read files they can get at on the storage.

## How it is made

- The library's key is 32 random bytes. PBKDF2 (SHA-256, 600,000 rounds) makes a key of the passphrase, which wraps the library's key with AES-256-GCM. The server keeps only that.
- Files are Tink's streaming AEAD, `AES256_GCM_HKDF_1MB`, after a header of 40 bytes that is authenticated with them. A changed, swapped or shortened file is refused, and a video can be read from the middle.
- The server takes nothing into an encrypted library that has not that header and exactly the size it should have, and refuses a request that holds a passphrase or a bare key.

A server that wanted to cheat could still withhold photos, or show an old one for a date. And an app that was itself tampered with could give the key away: the encryption is as trustworthy as the app that does it.
