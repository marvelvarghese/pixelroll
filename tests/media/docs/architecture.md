# media-tests: architecture

- `src/*.test.ts`: the lane. No files are needed.
- `corpus/real.py`, `corpus/real.json`: real camera files, by address and SHA-256, with what exiv2 says about each.
- `corpus/generate.py`: phone files we may not publish, made with the same structures.
- `src/live/corpus.live.ts`: the parsers over the whole corpus, from ranged reads.
- `corpus/stage.mjs`: the corpus through a deployed photos-worker's `assets:inspect`, which runs the real Images and Media Transformations bindings and stores nothing.
