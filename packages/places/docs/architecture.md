# places: architecture

- `build.py`: GeoNames' files to `src/data.ts`: columns sorted by latitude, deflated, 0.7 MB of base64.
- `src/index.ts`: unpacks it on first use, about 1.5 MB in memory, and looks only at the towns in the band of latitude around the point.
