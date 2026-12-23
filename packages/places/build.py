#!/usr/bin/env python3
"""Writes src/data.ts from GeoNames (https://www.geonames.org, CC BY 4.0).

  build.py <dir with cities5000.txt and admin1CodesASCII.txt>

Every town of 5,000 people or more: its place to a hundredth of a degree (about
a kilometre), its name, and its state and country. And how far it reaches, so that a
photo in the middle of Lisbon is from Lisbon, not from the parish of Graça.
Sorted by latitude, packed as
columns and deflated; `src/index.ts` reads it.
"""
import array, base64, math, pathlib, sys, zlib

D = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else sys.exit(__doc__))
states = {}
for line in (D / "admin1CodesASCII.txt").read_text("utf8").splitlines():
    code, name, *_ = line.split("\t")
    states[code] = name
towns = []
for line in (D / "cities5000.txt").read_text("utf8").splitlines():
    c = line.split("\t")
    if c[7] in ("PPLX", "PPLH", "PPLQ", "PPLW"):  # a part of a town; a town that is no more
        continue
    towns.append((round(float(c[4]) * 100), round(float(c[5]) * 100), c[1], f"{c[8]}\t{states.get(f'{c[8]}.{c[10]}', '')}", int(c[14])))

# How far a town reaches, in tenths of a kilometre: the circle its people fill
# at 6,000 to the square kilometre, up to 12 km.
reach = lambda people: min(120, round(10 * math.sqrt(max(0, people) / 6000 / math.pi)))
towns.sort()
regions = sorted({t[3] for t in towns})
index = {r: i for i, r in enumerate(regions)}
column = lambda kind, values: array.array(kind, values).tobytes()  # little-endian on every machine this runs on
blob = column("h", [t[0] for t in towns]) + column("h", [t[1] for t in towns]) + column("H", [index[t[3]] for t in towns]) + bytes(reach(t[4]) for t in towns) + "\n".join(regions).encode() + b"\0" + "\n".join(t[2] for t in towns).encode()
packed = base64.b64encode(zlib.compress(blob, 9)).decode()
(pathlib.Path(__file__).parent / "src/data.ts").write_text(
    "// Made by build.py from GeoNames (https://www.geonames.org), CC BY 4.0. Do not edit.\n"
    f"export const TOWNS = {len(towns)};\nexport const DATA =\n  \"{packed}\";\n"
)
print(f"{len(towns)} towns, {len(packed) >> 10} KB")
