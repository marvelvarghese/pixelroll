# places: runbook

## Bring the towns up to date

Download `cities5000.zip` and `admin1CodesASCII.txt` from <https://download.geonames.org/export/dump/>, unpack them into one directory, and run `python3 build.py <dir>`. Photos keep the place they were given; running their pipeline again names it anew.

## It is not deployed on its own

A change here reaches stage and prod when photos-worker deploys.
