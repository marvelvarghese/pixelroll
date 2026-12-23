#!/usr/bin/env python3
"""The corpus's real camera files, from raw.pixls.us (every one is CC0).

  real.py pick <getrepository.json> <dir>   chooses files, reads what exiv2 says
                                            about each (the site publishes it) and
                                            writes real.json next to this script
  real.py fetch <dir>                       downloads what real.json lists

The files are 1.2 GB, so the repository holds their addresses, checksums and
expected metadata, not the files. A file already in <dir> is not fetched again.
"""
import collections, concurrent.futures, hashlib, json, pathlib, re, subprocess, sys

HERE = pathlib.Path(__file__).parent
WANT = {"dng": 34, "cr3": 28, "cr2": 8, "nef": 10, "nrw": 1, "arw": 9, "raf": 8, "orf": 6, "rw2": 7, "pef": 5, "srw": 4}
# No picture inside but the sensor's own data (phones' apps, a scanner, Canon's
# HDR mode, which writes HEVC). Two small ones stay, to show that such a file
# gets an icon; these would only be more of the same.
WITHOUT_PREVIEW = {"be58e948626b", "6dea2735a31f", "c92496d31742", "3aac646ae2bb", "36708df67ff2", "8f82cfc6832e", "3e61f54fb982", "82e060c5197f", "df33cf394573"}
ICON = {"1d77dcc6cdb8", "4c65b8cda205"}
ORIENTATION = ["top, left", "top, right", "bottom, right", "bottom, left", "left, top", "right, top", "right, bottom", "left, bottom"]


def name(r):
    return f"{r['sha256'][:12]}.{r['ext']}"


def get(url, path):
    if not path.exists():
        part = path.with_suffix(path.suffix + ".part")
        subprocess.run(["curl", "-sfg", "--retry", "3", "-o", part, url.replace(" ", "%20")], check=True)
        part.rename(path)


def fetch(rows, out, what):
    out.mkdir(parents=True, exist_ok=True)
    # Four at a time: it is a volunteers' site.
    with concurrent.futures.ThreadPoolExecutor(4) as pool:
        list(pool.map(lambda r: what(r, out), rows))


def fetch_file(r, out):
    path = out / name(r)
    get(r["url"], path)
    if hashlib.sha256(path.read_bytes()).hexdigest() != r["sha256"]:
        path.unlink()
        raise SystemExit(f"{r['url']}: the file is not the one listed")


def expected(text):
    def g(*keys):
        for k in keys:
            m = re.search(rf"^Exif\.{re.escape(k)}[ \t]+(\S.*?)[ \t]*$", text, re.M)
            if m:
                return m[1]
    e = {"make": g("Image.Make"), "model": g("Image.Model"), "lensModel": g("Photo.LensModel"), "offsetTimeOriginal": g("Photo.OffsetTimeOriginal")}
    if g("Image.Orientation") in ORIENTATION:
        e["orientation"] = ORIENTATION.index(g("Image.Orientation")) + 1
    d = re.match(r"(\d{4}):(\d\d):(\d\d) (\d\d:\d\d:\d\d)$", g("Photo.DateTimeOriginal", "Image.DateTimeOriginal") or "")
    if d and d[1] > "1900":
        e["dateTimeOriginal"] = f"{d[1]}-{d[2]}-{d[3]}T{d[4]}"
    for key, tags in (("fNumber", ("Photo.FNumber", "Image.FNumber")), ("iso", ("Photo.ISOSpeedRatings", "Image.ISOSpeedRatings")), ("focalLength", ("Photo.FocalLength", "Image.FocalLength"))):
        n = re.match(r"F?([\d.]+)", g(*tags) or "")
        if n and float(n[1]) > 0:  # zeros: a lens the camera could not read
            e[key] = float(n[1])
    return {k: v for k, v in e.items() if v and not re.fullmatch(r"-+", str(v))}


def pick(listing, out):
    rows = json.loads(pathlib.Path(listing).read_text())
    rows = rows.get("data", rows) if isinstance(rows, dict) else rows
    found = collections.defaultdict(lambda: collections.defaultdict(dict))
    for r in rows:
        if "publicdomain/zero/1.0" not in r[5]:
            continue
        url, sha, mb, exif = re.search(r"href='([^']+)'", r[7]), re.search(r">([0-9a-f]{64})<", r[7]), re.search(r"\(([\d.]+)MB\)", r[7]), re.search(r"href='([^']+)'", r[8] or "")
        ext = url and url[1].rsplit(".", 1)[-1].lower()
        if not (url and sha and mb and exif) or ext not in WANT or float(mb[1]) >= 45:
            continue
        row = {"ext": ext, "camera": f"{r[0]} {r[1]}", "url": url[1], "sha256": sha[1], "mb": float(mb[1]), "exif": exif[1]}
        old = found[ext][r[0]].get(r[1])
        if not old or row["mb"] < old["mb"]:
            found[ext][r[0]][r[1]] = row  # each model's smallest file
    chosen = []
    for ext, n in WANT.items():
        makers = [sorted(m.values(), key=lambda r: r["mb"]) for m in found[ext].values()]
        turn = [r for i in range(n) for m in makers for r in m[i : i + 1]]  # every maker once, then again
        chosen += [r for r in turn[:n] if r["sha256"][:12] not in WITHOUT_PREVIEW]
    fetch(chosen, out, lambda r, d: (fetch_file(r, d), get(r["exif"], d / f"{r['sha256'][:12]}.txt")))
    for r in chosen:
        r["expected"] = expected((out / f"{r['sha256'][:12]}.txt").read_text(errors="replace"))
        del r["exif"]
        if r["sha256"][:12] in ICON:
            r["thumbnail"] = "icon"
    (HERE / "real.json").write_text(json.dumps(chosen, indent=1, ensure_ascii=False) + "\n")
    print(f"{len(chosen)} files, {sum(r['mb'] for r in chosen):.0f} MB")


if __name__ == "__main__":
    if len(sys.argv) == 4 and sys.argv[1] == "pick":
        pick(sys.argv[2], pathlib.Path(sys.argv[3]))
    elif len(sys.argv) == 3 and sys.argv[1] == "fetch":
        fetch(json.loads((HERE / "real.json").read_text()), pathlib.Path(sys.argv[2]), fetch_file)
    else:
        raise SystemExit(__doc__)
