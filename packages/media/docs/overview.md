# media

What a photo or video file says about itself, for the asset pipeline (photos-api design §4): who made it, when, where, with what settings, how large it is as shown, and where a preview or a motion photo's video is inside it.

`readMetadata(source, type)` takes a source it can read by range, so a file on a storage provider costs one to three small reads whatever its size. No dependencies; runs in a Worker and in Node.

| files | read from |
|---|---|
| JPEG, PNG, WebP | EXIF, XMP, the multi-picture index |
| HEIC, HEIF, AVIF | the `meta` box's EXIF and XMP items, size and rotation |
| DNG, CR2, NEF, NRW, ARW, PEF, SRW, ORF, RW2 | TIFF directories and, for some makers, the maker note |
| CR3, RAF | Canon's boxes; Fujifilm's header |
| MP4, MOV, 3GP | `moov`: tracks, Apple's `keys`, `©…` user data, `loci` |

## Depended on by

- **photos-worker**
- **media-tests**
