# media: architecture

- `source.ts`: `ByteSource`, and `rangedSource`, which reads in 128 KB windows, keeps them, and stops a file that asks for more than its budget.
- `sniff.ts`: what the bytes are, and `typeOf`: what PixelRoll takes a file as, from what its sender said and its name.
- `tiff.ts`: directories, values read only when asked for, loops refused. `exif.ts`: the tags in our words. `xmp.ts`: a dozen properties, looked up by name.
- `jpeg.ts`, `heif.ts`, `quicktime.ts`, `raw.ts`: one per family. `isobmff.ts`: the boxes three of them share.

Rules every reader keeps:

- **Times.** `dateTimeOriginal` is the camera's wall clock and `offsetTimeOriginal` its zone. Where no zone was written, the GPS clock gives it, but only when the difference is close to a real offset. Without one, the wall clock is read as UTC.
- **Zeros mean nothing.** A clock never set, a GPS without a fix, a lens the camera cannot read: the field is left out.
- **Sizes are as shown**, after rotation.
- **RAW is never decoded.** `previews` lists the finished JPEGs in the file; sensor data stored as lossless JPEG is told apart by its frame header. `bitmap` is the plain RGB thumbnail some DNGs have instead.
- **A damaged file never throws.** What was read before the damage is kept.
