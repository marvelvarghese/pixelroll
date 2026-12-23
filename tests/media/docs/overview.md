# media-tests

The media parsers' test lane: EXIF, XMP, HEIF, RAW and QuickTime structures built byte by byte in the tests, damaged files, and how little of a file is read. Run on `dev`.

`corpus/` describes 200 sample files (JPEG, HEIC, DNG, CR3 and other RAW, MP4, MOV, Live Photos, motion photos) and what each should read as. They are not in the repository: 1.3 GB of them come from raw.pixls.us (all CC0), the rest are made by `generate.py`.
