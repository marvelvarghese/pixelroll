#!/usr/bin/env python3
"""The corpus's made files: JPEG, HEIC, PNG, WebP, TIFF, GIF, MP4, MOV, Live
Photos and motion photos, written with Pillow, libheif and ffmpeg, with what
each should read as in <dir>/generated.json.

  pip install -r requirements.txt && generate.py <dir>

They are ours, so they carry no licence of anyone else's. They stand in for
phone files we may not publish: the structures (maker note, `keys`, `mpvd`,
XMP directory, Samsung trailer) are written byte for byte as phones write them.
"""
import io, json, math, pathlib, struct, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
import piexif, pillow_heif
from PIL import Image, ImageDraw
from PIL.PngImagePlugin import PngInfo

OUT = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else sys.exit(__doc__))
OUT.mkdir(parents=True, exist_ok=True)
pillow_heif.register_heif_opener()
made = []


def put(name, data, **expected):
    if data is not None:
        (OUT / name).write_bytes(data)
    pair = expected.pop("pair", None)
    made.append({"file": name, **({"pair": pair} if pair else {}), "expected": {k: v for k, v in expected.items() if v is not None}})


def picture(w, h, n):
    """A picture no other has: a gradient, a sun and a number."""
    im = Image.linear_gradient("L").resize((w, h))
    im = Image.merge("RGB", (im, im.rotate(90).resize((w, h)), im.point(lambda v: (v + n * 23) % 256)))
    d = ImageDraw.Draw(im)
    r = min(w, h) // 5
    x, y = (n * 97) % (w - r), (n * 61) % (h - r)
    d.ellipse((x, y, x + r, y + r), fill=(250, 220, 90))
    d.text((w // 3, h // 3), f"PixelRoll {n}", fill="white", font_size=h // 8)
    return im


def rational(v):
    return (round(v * 1000), 1000)


CAMERAS = [("Apple", "iPhone 15 Pro", "iPhone 15 Pro back triple camera 6.765mm f/1.78", 1.8, 6.8), ("Google", "Pixel 9", None, 1.7, 6.9), ("samsung", "SM-S928B", None, 1.7, 6.3), ("NIKON CORPORATION", "NIKON Z 6_2", "NIKKOR Z 24-70mm f/4 S", 4, 35), ("Canon", "Canon EOS R6", "RF50mm F1.8 STM", 2.8, 50)]
PLACES = [(27.988056, 86.925278, 8848.0), (-33.856784, 151.215297, 4.0), (-22.951916, -43.210487, 700.0), (40.689247, -74.044502, 93.0), (9.931233, 76.267303, 0.0)]
OFFSETS = ["+05:45", "+11:00", "-03:00", "-05:00", "+05:30"]


def exif(n, orientation=1, size=(0, 0), offset=True, gps=True, maker=None, gps_clock=False):
    make, model, lens, f, fl = CAMERAS[n % 5]
    lat, lon, alt = PLACES[n % 5]
    day = f"20{10 + n % 15:02d}:{1 + n % 12:02d}:{1 + n % 28:02d}"
    clock = f"{n % 24:02d}:{(n * 7) % 60:02d}:{(n * 13) % 60:02d}"
    e = {
        "0th": {271: make, 272: model, 274: orientation, 305: "PixelRoll corpus"},
        "Exif": {36867: f"{day} {clock}", 33437: rational(f), 33434: (1, 60 + n), 34855: 100 + n, 37386: rational(fl), 40962: size[0], 40963: size[1]},
        "GPS": {},
    }
    if lens:
        e["Exif"][42036] = lens
    want = {"make": make, "model": model, "lensModel": lens, "fNumber": f, "exposureTime": f"1/{60 + n}", "iso": 100 + n, "focalLength": fl, "dateTimeOriginal": f"{day.replace(':', '-')}T{clock}"}
    if offset:
        e["Exif"][36881] = OFFSETS[n % 5].encode()
        want["offsetTimeOriginal"] = OFFSETS[n % 5]
    if gps:
        dms = lambda v: ((int(abs(v)), 1), (int(abs(v) * 60 % 60), 1), (round(abs(v) * 3600 % 60 * 10000), 10000))
        e["GPS"] = {1: "N" if lat >= 0 else "S", 2: dms(lat), 3: "E" if lon >= 0 else "W", 4: dms(lon), 5: 0, 6: rational(alt)}
        want["gps"] = {"lat": lat, "lon": lon}
    if gps_clock:  # no offset written: the GPS clock gives it away. 06:30 UTC, so +05:30 is noon.
        e["Exif"][36867] = f"{day} 12:00:20"
        e["GPS"].update({7: ((6, 1), (30, 1), (18, 1)), 29: day})
        want.update(dateTimeOriginal=f"{day.replace(':', '-')}T12:00:20", offsetTimeOriginal="+05:30")
    if maker:
        e["Exif"][37500] = maker
    if orientation != 1:
        want["orientation"] = orientation
    return piexif.dump(e), {k: v for k, v in want.items() if v is not None}


def apple_maker_note(content_id):
    """Tag 17 is the id a Live Photo's two files share."""
    b = content_id.encode() + b"\0"
    head = b"Apple iOS\0\0\1MM"
    return head + struct.pack(">H", 2) + struct.pack(">HHII", 1, 9, 1, 14) + struct.pack(">HHII", 17, 2, len(b), 14 + 2 + 24 + 4) + struct.pack(">I", 0) + b


def xmp(attrs="", body=""):
    ns = {"xmp": "http://ns.adobe.com/xap/1.0/", "dc": "http://purl.org/dc/elements/1.1/", "exif": "http://ns.adobe.com/exif/1.0/", "photoshop": "http://ns.adobe.com/photoshop/1.0/", "lr": "http://ns.adobe.com/lightroom/1.0/", "GPano": "http://ns.google.com/photos/1.0/panorama/", "GCamera": "http://ns.google.com/photos/1.0/camera/", "Container": "http://ns.google.com/photos/1.0/container/", "Item": "http://ns.google.com/photos/1.0/container/item/"}
    return f'<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" {" ".join(f"xmlns:{k}=\"{v}\"" for k, v in ns.items())} {attrs}>{body}</rdf:Description></rdf:RDF></x:xmpmeta>'.encode()


def bag(name, items, kind="Bag"):
    return f"<{name}><rdf:{kind}>" + "".join(f"<rdf:li xml:lang='x-default'>{i}</rdf:li>" for i in items) + f"</rdf:{kind}></{name}>"


EDITED = xmp('xmp:Rating="4"', bag("dc:title", ["Sunrise &amp; tea"], "Alt") + bag("dc:description", ["From the caf\u00e9"], "Alt") + bag("dc:subject", ["Nepal", "Everest", "tea"]) + bag("lr:hierarchicalSubject", ["Places|Nepal|Everest"]))
EDITED_WANT = {"rating": 4, "title": "Sunrise & tea", "description": "From the caf\u00e9", "keywords": ["Places/Nepal/Everest", "tea"]}


def jpeg(im, **kw):
    b = io.BytesIO()
    im.save(b, "JPEG", quality=85, **kw)
    return b.getvalue()


def stills():
    n = 0
    for o in range(1, 9):  # every orientation, both ways up
        for w, h in ((1600, 1200), (1200, 1600)):
            x, want = exif(n, o, (w, h))
            size = (h, w) if o >= 5 else (w, h)
            put(f"jpeg-o{o}-{w}.jpg", jpeg(picture(w, h, n), exif=x), width=size[0], height=size[1], **want)
            n += 1
    for i, (label, kw) in enumerate([("plain", {}), ("progressive", {"progressive": True}), ("large", {}), ("nogps", {"gps": False}), ("nozone", {"offset": False}), ("gpsclock", {"offset": False, "gps_clock": True})]):
        w, h = (6000, 4000) if label == "large" else (1920, 1080)
        x, want = exif(n, 1, (w, h), **{k: v for k, v in kw.items() if k != "progressive"})
        put(f"jpeg-{label}.jpg", jpeg(picture(w, h, n), exif=x, progressive=bool(kw.get("progressive"))), width=w, height=h, **want)
        n += 1
    put("jpeg-bare.jpg", jpeg(picture(800, 600, n)), width=800, height=600)
    put("jpeg-grey.jpg", jpeg(picture(800, 600, n).convert("L")), width=800, height=600)
    put("jpeg-cmyk.jpg", jpeg(picture(800, 600, n).convert("CMYK")), width=800, height=600)
    put("jpeg-tiny.jpg", jpeg(picture(48, 32, n)), width=48, height=32)
    x, want = exif(n, 1, (1600, 1200))
    put("jpeg-xmp.jpg", jpeg(picture(1600, 1200, n), exif=x, xmp=EDITED), width=1600, height=1200, **want, **EDITED_WANT)
    put("jpeg-xmp-only.jpg", jpeg(picture(1600, 1200, n + 1), xmp=xmp('photoshop:DateCreated="2021-06-05T04:03:02+02:00" exif:GPSLatitude="48,51.5096N" exif:GPSLongitude="2,17.6695E"')), width=1600, height=1200, dateTimeOriginal="2021-06-05T04:03:02", offsetTimeOriginal="+02:00", gps={"lat": 48.858493, "lon": 2.294492})
    put("jpeg-360.jpg", jpeg(picture(2048, 1024, n + 2), xmp=xmp('GPano:ProjectionType="equirectangular"')), width=2048, height=1024, projectionType="EQUIRECTANGULAR")
    for i in range(28):
        w, h = ((4032, 3024), (3024, 4032), (1440, 1080), (1000, 1000))[i % 4]
        n += 1
        x, want = exif(n, 1, (w, h), offset=i % 3 != 0, gps=i % 5 != 0)
        extra = {"xmp": EDITED} if i % 6 == 1 else {}
        b = io.BytesIO()
        picture(w, h, n).save(b, "HEIF", quality=60, exif=x, **extra)
        put(f"heic-{i:02d}.heic", b.getvalue(), width=w, height=h, **want, **(EDITED_WANT if extra else {}))
    n += 1
    x, want = exif(n, 1, (1200, 900))
    for ext, fmt in (("webp", "WEBP"), ("png", "PNG")):
        b = io.BytesIO()
        picture(1200, 900, n).save(b, fmt, exif=x)
        put(f"{fmt.lower()}-exif.{ext}", b.getvalue(), width=1200, height=900, **want)
    info = PngInfo()
    info.add_itxt("XML:com.adobe.xmp", EDITED.decode())
    b = io.BytesIO()
    picture(640, 480, n).save(b, "PNG", pnginfo=info)
    put("png-xmp.png", b.getvalue(), width=640, height=480, **EDITED_WANT)
    for name, fmt, kw in (("webp-lossless.webp", "WEBP", {"lossless": True}), ("webp-lossy.webp", "WEBP", {}), ("tiff.tif", "TIFF", {}), ("tiff-lzw.tif", "TIFF", {"compression": "tiff_lzw"}), ("gif.gif", "GIF", {})):
        b = io.BytesIO()
        picture(640, 480, n).save(b, fmt, **kw)
        put(name, b.getvalue(), width=640, height=480)


def video(name, size=(1280, 720), seconds=2, fps=30, codec=("libx264", "-pix_fmt", "yuv420p", "-preset", "veryfast"), tags=None, args=(), turn=0, audio=True, seed=0):
    w, h = size
    cmd = ["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"testsrc2=size={w}x{h}:rate={fps}:duration={seconds},hue=h={seed * 37 % 360}"]
    if audio:
        cmd += ["-f", "lavfi", "-i", f"sine=frequency={300 + seed * 20}:duration={seconds}", "-c:a", "aac", "-shortest"]
    cmd += ["-c:v", *codec]
    for k, v in (tags or {}).items():
        cmd += ["-metadata", f"{k}={v}"]
    path = OUT / name
    first = path.with_name(f"_{name}") if turn else path
    subprocess.run([*cmd, *args, first], check=True)
    if turn:  # a phone held upright: the pixels lie on their side, the header turns them
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-display_rotation", str(turn), "-i", first, "-c", "copy", "-map_metadata", "0", *args, path], check=True)
        first.unlink()


KEYS = ("-movflags", "use_metadata_tags+faststart")
APPLE = "com.apple.quicktime."


def movies():
    jobs = []

    def add(name, expected, **kw):
        jobs.append((name, kw))
        w, h = kw.get("size", (1280, 720))
        if kw.get("turn") in (90, -90):
            w, h = h, w
        put(name, None, **{"width": w, "height": h, "durationMs": round(kw.get("seconds", 2) * 1000), "fps": kw.get("fps", 30), "videoCodec": "avc1", **({} if kw.get("audio") is False else {"audioCodec": "mp4a"}), **expected})

    created = {"creation_time": "2022-03-04T05:06:07Z"}
    at = {"dateTimeOriginal": "2022-03-04T05:06:07", "offsetTimeOriginal": "+00:00"}
    hevc = ("libx265", "-pix_fmt", "yuv420p", "-preset", "ultrafast", "-tag:v", "hvc1", "-x265-params", "log-level=none")
    add("mp4-plain.mp4", {}, seed=1)
    add("mp4-created.mp4", at, tags=created, seed=2)
    add("mp4-moov-last.mp4", at, tags=created, args=("-movflags", "0"), seed=3)
    add("mp4-faststart.mp4", at, tags=created, args=("-movflags", "+faststart"), seed=4)
    add("mp4-fragmented.mp4", {**at, "fps": None}, tags=created, args=("-movflags", "frag_keyframe+empty_moov+global_sidx"), seed=5)
    made[-1]["thumbnail"] = "icon"  # Media Transformations does not take one
    add("mp4-android.mp4", {**at, "gps": {"lat": 27.5916, "lon": 86.564}}, tags={**created, "location": "+27.5916+086.5640/"}, seed=6)
    add("mp4-60fps.mp4", at, tags=created, fps=60, seed=7)
    add("mp4-silent.mp4", at, tags=created, audio=False, seed=8)
    add("mp4-upright.mp4", at, tags=created, turn=90, seed=9)
    add("mp4-upside.mp4", at, tags=created, turn=180, seed=10)
    add("mp4-1080p.mp4", at, tags=created, size=(1920, 1080), seed=11)
    add("mp4-hevc.mp4", {**at, "videoCodec": "hvc1"}, tags=created, codec=hevc, seed=12)
    add("mp4-long.mp4", at, tags=created, size=(320, 240), seconds=75, fps=10, seed=13)
    add("mp4-short.mp4", at, tags=created, seconds=0.5, seed=14)
    for i in range(12):
        lat, lon, alt = PLACES[i % 5]
        off = OFFSETS[i % 5]
        tags = {**created, APPLE + "make": "Apple", APPLE + "model": f"iPhone {11 + i % 5}", APPLE + "software": f"17.{i}", APPLE + "creationdate": f"2023-0{1 + i % 9}-11T0{i % 10}:15:30{off.replace(':', '')}", APPLE + "location.ISO6709": f"{lat:+08.4f}{lon:+09.4f}{alt:+08.3f}/"}
        want = {"make": "Apple", "model": f"iPhone {11 + i % 5}", "software": f"17.{i}", "dateTimeOriginal": f"2023-0{1 + i % 9}-11T0{i % 10}:15:30", "offsetTimeOriginal": off, "gps": {"lat": round(lat, 4), "lon": round(lon, 4)}}
        extra = {"codec": hevc} if i % 4 == 3 else {"turn": -90} if i % 4 == 1 else {}
        if "codec" in extra:
            want["videoCodec"] = "hvc1"
        add(f"mov-iphone-{i:02d}.mov", want, tags=tags, args=KEYS, seed=20 + i, **extra)
    add("mov-prores.mov", {**at, "videoCodec": "apco", "audioCodec": "mp4a"}, tags=created, codec=("prores", "-profile:v", "0", "-pix_fmt", "yuv422p10le"), size=(640, 360), seed=40)
    for i in range(5):  # Live Photos: a still and a short video with one id
        cid = f"0F1E2D3C-4B5A-6978-8796-A5B4C3D2E1F{i}"
        add(f"live-{i}.mov", {"contentId": cid, "make": "Apple"}, tags={APPLE + "content.identifier": cid, APPLE + "make": "Apple"}, args=KEYS, size=(960, 720), seconds=2.5, seed=50 + i)
        made[-1]["pair"] = f"live-{i}"
        x, want = exif(i * 5, 1, (1600, 1200), maker=apple_maker_note(cid))
        b = io.BytesIO()
        ext, fmt = ("jpg", "JPEG") if i == 4 else ("heic", "HEIF")
        picture(1600, 1200, 200 + i).save(b, fmt, quality=70, exif=x)
        put(f"live-{i}.{ext}", b.getvalue(), pair=f"live-{i}", width=1600, height=1200, contentId=cid, **want)
    video("_motion.mp4", size=(640, 480), seconds=1.5, seed=60)
    with ThreadPoolExecutor(3) as pool:
        list(pool.map(lambda j: video(j[0], **j[1]), jobs))


def motion_photos():
    clip = (OUT / "_motion.mp4").read_bytes()
    (OUT / "_motion.mp4").unlink()
    size = len(clip)
    items = lambda mime, pad=0: "<Container:Directory><rdf:Seq>" + f"<rdf:li rdf:parseType='Resource'><Container:Item Item:Mime='{mime}' Item:Semantic='Primary' Item:Length='0' Item:Padding='{pad}'/></rdf:li>" + f"<rdf:li rdf:parseType='Resource'><Container:Item Item:Mime='video/mp4' Item:Semantic='MotionPhoto' Item:Length='{size}' Item:Padding='0'/></rdf:li>" + "</rdf:Seq></Container:Directory>"

    def make(name, seed, still, tail=clip, after=0):
        data = still + tail
        put(name, data, width=1600, height=1200, motion={"offset": len(data) - after - size, "length": size})

    make("motion-google.jpg", 300, jpeg(picture(1600, 1200, 300), xmp=xmp('GCamera:MotionPhoto="1" GCamera:MotionPhotoVersion="1"', items("image/jpeg"))))
    make("motion-micro.jpg", 301, jpeg(picture(1600, 1200, 301), xmp=xmp(f'GCamera:MicroVideo="1" GCamera:MicroVideoOffset="{size}"')))
    # Samsung's trailer: a record with a name, a directory that points back at it, and SEFT.
    record = struct.pack("<HHI", 0, 0x0A30, 16) + b"MotionPhoto_Data" + clip
    directory = b"SEFH" + struct.pack("<II", 106, 1) + struct.pack("<HHII", 0, 0x0A30, len(record), len(record))
    trailer = directory + struct.pack("<I", len(directory)) + b"SEFT"
    make("motion-samsung.jpg", 302, jpeg(picture(1600, 1200, 302)), record + trailer, len(trailer))
    b = io.BytesIO()
    picture(1600, 1200, 303).save(b, "HEIF", quality=70, xmp=xmp('GCamera:MotionPhoto="1"', items("image/heic", 8)))
    make("motion-heic.heic", 303, b.getvalue(), struct.pack(">I", size + 8) + b"mpvd" + clip)


stills()
movies()
motion_photos()
(OUT / "generated.json").write_text(json.dumps(made, indent=1, ensure_ascii=False) + "\n")
print(f"{len(made)} files, {sum((OUT / m['file']).stat().st_size for m in made) / 1e6:.0f} MB")
