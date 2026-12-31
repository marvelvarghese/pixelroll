# pixelroll-on-the-phone: design

## 1. Cleanup
| Kind | Found by |
|---|---|
| Exact copies | the same size, then the same checksum |
| Near copies | taken within a minute of each other and nearly the same small picture |
| Blurry | how sharp the sharpest part is; on the iPhone Apple's score beside it |
| Screenshots | the phone's own mark, or its folder; from 30 days on, since tickets live there |

Never offered: favourites, edited, shared and locked photos, and those in an album. Never ticked beforehand: blurry ones and screenshots. Of copies the best one stays: the original before one that was sent, the larger before the smaller. Deleting goes through the phone's own question into its own trash.

Free up space takes away the phone's copy of what is safe in storage. Cleanup takes the photo away everywhere. No photo is counted in both.

## 2. Trips
Home is where most days are; it is worked out on the phone and kept there. A trip is at least one night more than 50 km from home with 15 photos or more. It is offered once the person is back: "5 days in Munnar, 84 photos. Make an album?"

## 3. Search
- **Model:** EmbeddingGemma 2 in its text and photo form, 388 MB, Apache 2.0, the same file on both phones. It is fetched after a yes, on Wi-Fi.
- **Reading:** newest first, on the charger, a few at a time; about 5 MB of numbers for 20,000 photos. Of photos that are only in the library the preview is read, when there is a connection.
- **Asking:** dates and towns are taken out of the words first; names, albums and cameras come first in the answer; below a cut-off set with a test set, nothing is shown.
- **The server is not asked.** PXI's smart search stays paused.

## 4. People
Off until switched on. Faces are found and told apart on the phone, with models whose licences allow it. The person gives the names; a photo's details show them. Everything is deleted with one press.

## 5. The website
What the library knows without looking into a picture: exact copies by checksum, screenshots by name and size, trips by date and place (PXF-5). Nothing the phones worked out is sent to it.

## 6. Out of scope
Deleting anything by itself, sending faces or fingerprints anywhere, guessing who somebody is from a public source.
