"""The landing hero rotation: photo rules, renditions and where candidates come from.

Reuses the trail photo pipeline (app/trail_photos.py) for decoding untrusted
images, WebP encoding, allowlisted downloads and Storage, and the photo
search script's Commons / Openverse parsers and subject filters
(scripts/find_trail_photos.py), so the same licence rules and credit
cleanup apply. Hero-specific rules on top:

- licences: CC0, CC BY and CC BY-SA only (no public-domain marks, no
  stock-site licences);
- landscape (the search's aspect range) and at least MIN_WIDTH px wide;
- the original kept in a private bucket; AVIF + WebP renditions at
  LANDSCAPE_WIDTHS and portrait crops at PORTRAIT_SIZES, stored in the
  public trail-photos bucket under landing/ (see "renditions" below).
"""

import io
import json
import re
import urllib.error
import urllib.parse
import urllib.request
import uuid
from dataclasses import dataclass
from typing import Callable

from PIL import Image, ImageCms, ImageOps, UnidentifiedImageError

from app.photo_credit import is_junk_credit
from app.trail_photos import (
    ACCEPTED_FORMATS,
    COMMONS_ORIGINAL,
    MAX_SOURCE_BYTES,
    MAX_SOURCE_PIXELS,
    USER_AGENT,
    PhotoError,
    _resized,
)
from scripts.find_trail_photos import (
    COMMONS_API,
    COMMONS_PROPS,
    MAX_ASPECT,
    MIN_ASPECT,
    NOT_LANDSCAPE,
    OPENVERSE_API,
    SPECIES,
    commons_candidates,
    openverse_candidates,
    strip_html,
)

PREFIX = "landing/"
MIN_WIDTH = 2000
# What a downloaded copy must still have (a search result's listed width
# is checked against MIN_WIDTH first).
MIN_FETCHED_WIDTH = 1600
MAX_PER_SEASON = 8
MAX_URL = 500
OWNER_LICENSES = {
    "all-rights-reserved": ("All rights reserved", None),
    "cc-by-4.0": ("CC BY 4.0", "https://creativecommons.org/licenses/by/4.0/"),
    "cc-by-sa-4.0": ("CC BY-SA 4.0", "https://creativecommons.org/licenses/by-sa/4.0/"),
    "cc0": ("CC0 1.0", "https://creativecommons.org/publicdomain/zero/1.0/"),
}

# "CC BY-SA 4.0", "CC-BY-2.0", "CC BY 3.0 de" (a ported licence), "CC0", "CC0 1.0".
ALLOWED_LICENSE = re.compile(r"^(cc0(\s+1\.0)?|cc[- ]by(-sa)?[- ]\d(\.\d)?([- ][a-z]{2,3})?)$", re.I)
OPENVERSE_HERO_LICENSES = ("by", "by-sa", "cc0")
# Openverse results we can download (trail_photos.FETCH_HOSTS).
OPENVERSE_SOURCES = ("flickr", "wikimedia")
JUNK_AUTHOR = re.compile(r"^(unknown|anonymous|own work|see below|author|n/?a|none)\b", re.I)
EMAIL = re.compile(r"[\w.+-]+@[\w-]+\.[\w.]+")


class SearchError(RuntimeError):
    """The photo source didn't answer; safe to show the admin."""


# ---------------------------------------------------------------- rules

def license_allowed(license: str | None) -> bool:
    return bool(license) and bool(ALLOWED_LICENSE.match(license.strip()))


def clean_author(raw: str | None) -> str | None:
    """A credit-ready author name, or None when there's nobody to credit.

    The search's rules (no unknown / anonymous, no email addresses) plus the
    junk Commons Artist fields carry: markup, "User:" prefixes, "(talk)",
    "Photo by", and the photo search's own junk rule (greetings, notices,
    signatures: app.photo_credit)."""
    name = strip_html(raw or "")
    name = re.sub(r"\((talk|discuss|contribs)\)", "", name, flags=re.I)
    name = re.sub(r"^(photo(graph)?\s*(by|:)\s*|by\s+|user:\s*)", "", name.strip(), flags=re.I)
    name = re.sub(r"\s+", " ", name).strip(" ,.;-·")
    if not name or JUNK_AUTHOR.match(name) or EMAIL.search(name) or is_junk_credit(name):
        return None
    return name


def problem(candidate: dict) -> str | None:
    """Why a candidate can't go in the hero, or None if it can."""
    if not license_allowed(candidate.get("license")):
        return f"Licence {candidate.get('license') or 'unknown'} isn't CC0, CC BY or CC BY-SA."
    if not clean_author(candidate.get("photographer")):
        return "No author to credit."
    if not candidate.get("source_url") or not candidate.get("license_url"):
        return "No source page or licence link to credit."
    width, height = candidate.get("width") or 0, candidate.get("height") or 0
    if not height or not MIN_ASPECT <= width / height <= MAX_ASPECT:
        return "Not a landscape photo."
    if width < MIN_WIDTH:
        return f"Only {width} px wide; the hero needs {MIN_WIDTH} px."
    title = re.sub(r"([a-z])([A-Z])", r"\1 \2", candidate.get("title") or "").replace("_", " ")
    if SPECIES.search(candidate.get("title") or "") or NOT_LANDSCAPE.search(title):
        return "Subject isn't a landscape."
    return None


def candidate_out(candidate: dict, **extra) -> dict:
    """What the admin picker sees for a candidate (credit cleaned up)."""
    return {
        "id": candidate["id"],
        "source": candidate["source"],
        "origin": candidate.get("origin"),
        "title": (candidate.get("title") or "")[:200],
        "preview_url": candidate.get("preview_url") or candidate.get("image_url"),
        "width": candidate.get("width") or 0,
        "height": candidate.get("height") or 0,
        "author": clean_author(candidate.get("photographer")) or "",
        "license": (candidate.get("license") or "")[:80],
        "license_url": candidate.get("license_url"),
        "source_url": candidate.get("source_url"),
        "problem": problem(candidate),
        **extra,
    }


def credit_from(candidate: dict) -> dict:
    """The row's credit columns for a candidate that passed problem()."""
    return {
        "source": candidate["source"],
        "author": clean_author(candidate.get("photographer"))[:200],
        "license": candidate["license"].strip()[:80],
        "license_url": candidate["license_url"],
        "source_url": candidate["source_url"],
    }


def credit_url(url: str | None) -> str | None:
    """A trimmed http(s) link, or None when blank; ValueError for anything else."""
    url = (url or "").strip()
    if not url:
        return None
    if len(url) > MAX_URL or not re.match(r"^https?://[^\s/]+\.[^\s]*$", url, re.I):
        raise ValueError("Links must start with http:// or https://.")
    return url


def credit_problem(source: str, author: str, license: str, license_url: str | None,
                   source_url: str | None) -> str | None:
    """Why a credit can't be saved, or None (the table's credit check, in words)."""
    if not author.strip() or len(author) > 200:
        return "Add the photographer's name (up to 200 characters)."
    if not license.strip() or len(license) > 80:
        return "Add the licence (up to 80 characters)."
    if source != "owner" and not source_url:
        return "Add the link to the photo's page, so the credit can point to it."
    if source in ("commons", "openverse") and not license_url:
        return "Add the licence link."
    return None


# ---------------------------------------------------------------- renditions
#
# Every photo keeps its original (private bucket ORIGINALS_BUCKET) and is
# published as AVIF + WebP files at the widths a 100vw hero needs, plus
# 9:16 portrait crops around the focal point for phones (served through a
# <picture> source; frontend app/landing/HeroCarousel.tsx). Each file has a
# byte budget: the quality steps down until it fits, never below the floor
# (detail wins over the budget).
#
# Landscape files are for big and high-DPI screens, so they start higher than
# thumbnails: AVIF q70 and WebP q82, stepping down only as far as AVIF q58 /
# WebP q78. On these photos, Pillow's AVIF at q70 is 1.1-1.5 MB at 3840 px
# (q58 is ~0.85-1.05 MB), so the budgets below keep the widest file near
# 900 KB. Each width is cut straight from the widest one (Lanczos, no
# sharpening pass), not from the next size up. Portrait crops are for phones
# and keep their lower, older settings.

ORIGINALS_BUCKET = "landing-originals"
LANDSCAPE_WIDTHS = (1280, 1920, 2560, 3200, 3840)
# (width, height): phones (<= 500 CSS px, any DPR) get 1080; tablets 1440.
PORTRAIT_SIZES = ((1080, 1920), (1440, 2560))
PORTRAIT_RATIO = 9 / 16
KB = 1024
# AVIF byte budgets; WebP (the fallback) gets WEBP_BUDGET_FACTOR times as much.
LANDSCAPE_BUDGETS = {1280: 170 * KB, 1920: 330 * KB, 2560: 520 * KB, 3200: 720 * KB, 3840: 900 * KB}
PORTRAIT_BUDGETS = {1080: 150 * KB, 1440: 300 * KB}
AVIF_QUALITIES = (70, 66, 62, 58)
PORTRAIT_AVIF_QUALITIES = (50, 46, 42, 38)
WEBP_QUALITIES = (82, 78)
PORTRAIT_WEBP_QUALITIES = (80, 75, 70, 65)
WEBP_BUDGET_FACTOR = 1.6
# The trail-photos bucket's per-file limit is 2 MB.
MAX_FILE_BYTES = 1900 * KB
# Only for a file over that limit at its floor (a very detailed photo at 3840 px).
CAP_QUALITIES = (74, 70, 65, 60, 55, 50, 45, 40)
# Legacy columns (full/medium/small_path) point at these WebP files: the
# admin's previews, the "last photo" cookie and older clients use them.
FULL_WIDTH = 1920
MEDIUM_WIDTH_HERO = 1280
SMALL_WIDTH = 1280
# A Commons original too big to take is fetched as a thumbnail this wide.
ORIGINAL_FALLBACK_WIDTH = 3840
ORIGINAL_TYPES = {"JPEG": ("jpg", "image/jpeg"), "MPO": ("jpg", "image/jpeg"),
                  "PNG": ("png", "image/png"), "WEBP": ("webp", "image/webp")}


@dataclass(frozen=True)
class Rendition:
    kind: str  # "l" (landscape, the photo as shot) or "p" (portrait crop)
    width: int
    height: int
    webp: bytes
    avif: bytes | None  # None if this server's Pillow can't write AVIF


@dataclass(frozen=True)
class HeroRenditions:
    landscape: tuple[Rendition, ...]
    portrait: tuple[Rendition, ...]
    # Where the focal point sits inside the portrait crop (percent): its object-position.
    portrait_position: tuple[float, float]
    # The original's size, as decoded.
    width: int
    height: int


def avif_supported() -> bool:
    from PIL import features
    return bool(features.check("avif"))


def _webp_hero(image: Image.Image, quality: int) -> bytes:
    """WebP, the fallback for browsers without AVIF: method 4 is ~3x faster than 6 at 3200 px."""
    out = io.BytesIO()
    image.save(out, "WEBP", quality=quality, method=4)
    return out.getvalue()


def _avif(image: Image.Image, quality: int) -> bytes:
    out = io.BytesIO()
    image.save(out, "AVIF", quality=quality, speed=6)
    return out.getvalue()


def _within(encode: Callable[[Image.Image, int], bytes], image: Image.Image, budget: int,
            qualities: tuple[int, ...]) -> bytes:
    """The best quality that fits the budget, else the floor's file. A file
    still over the storage limit at the floor keeps stepping down
    (CAP_QUALITIES) until it fits that limit."""
    data = b""
    for quality in qualities:
        data = encode(image, quality)
        if len(data) <= budget:
            return data
    for quality in (q for q in CAP_QUALITIES if q < qualities[-1]):
        if len(data) <= MAX_FILE_BYTES:
            break
        data = encode(image, quality)
    if len(data) > MAX_FILE_BYTES:
        raise PhotoError("This photo is too detailed to publish at hero size. Try another.")
    return data


def _rendition(kind: str, image: Image.Image, budget: int, avif_qualities: tuple[int, ...],
               avif: bool, webp_qualities: tuple[int, ...] = WEBP_QUALITIES) -> Rendition:
    return Rendition(
        kind=kind, width=image.width, height=image.height,
        webp=_within(_webp_hero, image, round(budget * WEBP_BUDGET_FACTOR), webp_qualities),
        avif=_within(_avif, image, budget, avif_qualities) if avif else None,
    )


def landscape_widths(width: int) -> list[int]:
    """The listed widths the photo covers, plus its own width when that's
    well past the last one (a 2000 px upload also gets a 2000 px file)."""
    widths = [w for w in LANDSCAPE_WIDTHS if w <= width]
    if not widths or width > widths[-1] * 1.1 and width < LANDSCAPE_WIDTHS[-1]:
        widths.append(width)
    return widths


def _budget(budgets: dict[int, int], width: int) -> int:
    return next((budgets[w] for w in sorted(budgets) if w >= width), max(budgets.values()))


def portrait_crop(width: int, height: int, focal_x: float, focal_y: float
                  ) -> tuple[tuple[int, int, int, int], tuple[float, float]]:
    """The 9:16 box (left, top, right, bottom) centred on the focal point as
    far as the edges allow, and the focal point's position inside it (%)."""
    crop_h = height
    crop_w = min(width, round(crop_h * PORTRAIT_RATIO))
    if crop_w == width:
        crop_h = min(height, round(crop_w / PORTRAIT_RATIO))
    fx, fy = width * focal_x / 100, height * focal_y / 100
    left = min(max(0, round(fx - crop_w / 2)), width - crop_w)
    top = min(max(0, round(fy - crop_h / 2)), height - crop_h)
    inside = (round(min(100.0, max(0.0, (fx - left) / crop_w * 100)), 1),
              round(min(100.0, max(0.0, (fy - top) / crop_h * 100)), 1))
    return (left, top, left + crop_w, top + crop_h), inside


def make_portraits(image: Image.Image, focal_x: float, focal_y: float,
                   avif: bool | None = None) -> tuple[tuple[Rendition, ...], tuple[float, float]]:
    """Portrait crops at PORTRAIT_SIZES (only sizes the crop covers, within
    10%), or one at the crop's own size when it's smaller than all of them."""
    box, position = portrait_crop(image.width, image.height, focal_x, focal_y)
    return _portraits_from_crop(image.crop(box), avif), position


def _portraits_from_crop(crop: Image.Image, avif: bool | None = None) -> tuple[Rendition, ...]:
    avif = avif_supported() if avif is None else avif
    sizes = [(w, h) for w, h in PORTRAIT_SIZES if crop.width >= w * 0.9]
    if not sizes:
        sizes = [(crop.width, crop.height)]
    out = []
    for w, h in sizes:
        resized = crop if (crop.width, crop.height) == (w, h) else crop.resize((w, h), Image.Resampling.LANCZOS)
        out.append(_rendition("p", resized, _budget(PORTRAIT_BUDGETS, w), PORTRAIT_AVIF_QUALITIES, avif,
                               PORTRAIT_WEBP_QUALITIES))
    return tuple(out)


# A JPEG decodes at 1/2, 1/4 ... scale only when that still covers this:
# the widest rendition, and a 9:16 crop tall enough for the 1440 px portrait.
DRAFT_SIZE = (LANDSCAPE_WIDTHS[-1], round(PORTRAIT_SIZES[-1][1] * 0.9))
# Pixels we decode at most (~120 MB). A larger JPEG decodes at half scale
# (still over DRAFT_SIZE); a larger PNG / WebP is refused (a Commons one is
# then fetched as its 3840 px JPEG thumbnail).
MAX_DECODED_PIXELS = 30_000_000
# Longest side kept after decoding: anything bigger is scaled down first, so
# the API (512 MB on Render) never holds more than ~24 MP of pixels. The
# admin page downscales to this before uploading too (frontend lib/heroUpload.ts).
MAX_EDGE = 6000


def _decode_lean(data: bytes) -> Image.Image:
    """trail_photos.decode_image's checks, with one full-size copy instead of
    three (orientation and colour profile applied in place): a 24 MP photo
    is ~100 MB of pixels, and the API runs in 512 MB."""
    if len(data) > MAX_SOURCE_BYTES:
        raise PhotoError("That image is over 40 MB.")
    try:
        with Image.open(io.BytesIO(data)) as probe:
            if probe.format not in ACCEPTED_FORMATS:
                raise PhotoError("Use a JPEG, PNG or WebP image.")
            if probe.width * probe.height > MAX_SOURCE_PIXELS:
                raise PhotoError("That image has too many pixels to process.")
            probe.verify()
        image = Image.open(io.BytesIO(data))
        image.draft("RGB", DRAFT_SIZE)
        if image.width * image.height > MAX_DECODED_PIXELS:
            raise PhotoError("That image is too large to process here (over 30 megapixels). "
                             "Export a JPEG, or one under 30 megapixels.")
        image.load()
        profile = image.info.get("icc_profile")
        if max(image.size) > MAX_EDGE:
            image.thumbnail((MAX_EDGE, MAX_EDGE), Image.Resampling.LANCZOS)
        if image.mode != "RGB":
            image = image.convert("RGB")
        ImageOps.exif_transpose(image, in_place=True)
        if profile:
            try:
                source = ImageCms.ImageCmsProfile(io.BytesIO(profile))
                ImageCms.profileToProfile(image, source, ImageCms.createProfile("sRGB"), inPlace=True)
            except (ImageCms.PyCMSError, OSError):
                pass
        image.info.clear()
        return image
    except (UnidentifiedImageError, Image.DecompressionBombError, OSError, SyntaxError) as error:
        raise PhotoError("That file isn't an image we can read.") from error


def decode_hero(data: bytes, min_width: int = MIN_FETCHED_WIDTH) -> Image.Image:
    """Untrusted bytes -> an upright sRGB image that meets the hero's rules."""
    image = _decode_lean(data)
    if image.width < min_width:
        raise PhotoError(f"The image is {image.width}px wide; the hero needs at least {min_width}px.")
    if not MIN_ASPECT <= image.width / image.height <= MAX_ASPECT:
        raise PhotoError("Hero photos must be landscape (about 5:4 to 12:5).")
    return image


def make_renditions(data: bytes, min_width: int = MIN_FETCHED_WIDTH, focal_x: float = 50.0,
                    focal_y: float = 50.0) -> HeroRenditions:
    """Untrusted image bytes -> every landscape and portrait rendition (metadata dropped)."""
    image = decode_hero(data, min_width)
    avif = avif_supported()
    size = image.size
    widths = landscape_widths(image.width)
    box, position = portrait_crop(*size, focal_x, focal_y)
    # Only the crop and the widest rendition are cut from the full-size
    # pixels, which are then let go (memory: see _decode_lean); every smaller
    # size is one resize from the widest, so no size is softened twice.
    crop = image.crop(box)
    widest = _resized(image, widths[-1])
    del image
    portrait = _portraits_from_crop(crop, avif)
    del crop
    # Widest first, while nothing else is held: its AVIF encode is the
    # pipeline's peak (~200 MB for 3840 px).
    landscape = []
    for width in reversed(widths):
        sized = widest if width == widest.width else _resized(widest, width)
        landscape.append(_rendition("l", sized, _budget(LANDSCAPE_BUDGETS, width), AVIF_QUALITIES, avif))
        del sized
    return HeroRenditions(landscape=tuple(reversed(landscape)), portrait=portrait, portrait_position=position,
                          width=size[0], height=size[1])


def original_kind(data: bytes) -> tuple[str, str]:
    """(extension, content type) of an original we accepted."""
    with Image.open(io.BytesIO(data)) as probe:
        if probe.format not in ORIGINAL_TYPES:
            raise PhotoError("Use a JPEG, PNG or WebP image.")
        return ORIGINAL_TYPES[probe.format]


def new_stem() -> str:
    return str(uuid.uuid4())


def rendition_path(stem: str, rendition: Rendition, fmt: str) -> str:
    size = f"{rendition.width}" if rendition.kind == "l" else f"{rendition.width}x{rendition.height}"
    return f"{PREFIX}{stem}-{rendition.kind}{size}.{fmt}"


def rendition_files(stem: str, renditions: tuple[Rendition, ...]) -> list[tuple[str, bytes, str]]:
    """(storage path, bytes, content type) for each file of these renditions."""
    files = []
    for r in renditions:
        files.append((rendition_path(stem, r, "webp"), r.webp, "image/webp"))
        if r.avif is not None:
            files.append((rendition_path(stem, r, "avif"), r.avif, "image/avif"))
    return files


def _entries(stem: str, renditions: tuple[Rendition, ...]) -> list[dict]:
    return [{"w": r.width, "h": r.height, "webp": rendition_path(stem, r, "webp"),
             "avif": rendition_path(stem, r, "avif") if r.avif is not None else None} for r in renditions]


def manifest(stem: str, made: HeroRenditions, portrait_stem: str | None = None) -> dict:
    """What landing_hero_images.renditions stores: storage paths per size."""
    return {
        "landscape": _entries(stem, made.landscape),
        "portrait": _entries(portrait_stem or stem, made.portrait),
        "portrait_position": list(made.portrait_position),
    }


def legacy_paths(stem: str, made: HeroRenditions) -> tuple[str, str, str]:
    """full / medium / small: the WebP files nearest FULL_WIDTH, MEDIUM_WIDTH_HERO, SMALL_WIDTH."""
    def nearest(width: int) -> str:
        best = min(made.landscape, key=lambda r: (abs(r.width - width), r.width))
        return rendition_path(stem, best, "webp")
    return nearest(FULL_WIDTH), nearest(MEDIUM_WIDTH_HERO), nearest(SMALL_WIDTH)


def manifest_paths(renditions: dict | None) -> list[str]:
    """Every file a stored manifest names."""
    paths = []
    for key in ("landscape", "portrait"):
        for entry in (renditions or {}).get(key) or []:
            paths += [p for p in (entry.get("webp"), entry.get("avif")) if p]
    return paths


def hero_fetch_urls(candidate: dict) -> list[str]:
    """Where to download a candidate from: a Commons original in full (the
    hero keeps it and makes 3200 px files from it), with a 3840 px thumbnail
    as the fallback when the original is too big to take."""
    url, width = candidate["image_url"], candidate.get("width") or 0
    match = COMMONS_ORIGINAL.match(url)
    if match and width > ORIGINAL_FALLBACK_WIDTH:
        path, name = match.groups()
        thumb = (f"https://upload.wikimedia.org/wikipedia/commons/thumb/{path}/{name}/"
                 f"{ORIGINAL_FALLBACK_WIDTH}px-{name}")
        return [url.split("?")[0], thumb]
    return [url.split("?")[0] if match else url]


def fetch_original(candidate: dict, fetch: Callable[[str], bytes], focal_x: float = 50.0,
                   focal_y: float = 50.0) -> tuple[bytes, HeroRenditions]:
    """Download a candidate (the original first, hero_fetch_urls) and make its
    renditions; SourceBusy from the fetch propagates."""
    last: PhotoError | None = None
    for url in hero_fetch_urls(candidate):
        try:
            data = fetch(url)
            return data, make_renditions(data, focal_x=focal_x, focal_y=focal_y)
        except PhotoError as error:
            last = error  # try the thumbnail after the original
    raise last or PhotoError("Couldn't download the image.")


# ---------------------------------------------------------------- remote search

HttpGet = Callable[[str, dict], dict | None]


def http_get(url: str, params: dict) -> dict | None:
    """GET JSON with the app's User-Agent; None on a 404."""
    query = f"{url}?{urllib.parse.urlencode(params)}" if params else url
    request = urllib.request.Request(query, headers={"User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            return json.loads(response.read(5 * 1024 * 1024))
    except urllib.error.HTTPError as error:
        if error.code == 404:
            return None
        raise SearchError(f"The photo source answered HTTP {error.code}. Try again shortly.") from None
    except (urllib.error.URLError, TimeoutError, ValueError):
        raise SearchError("Couldn't reach the photo source. Try again shortly.") from None


def _openverse_usable(data: dict | None) -> dict:
    results = [r for r in (data or {}).get("results", [])
               if r.get("source") in OPENVERSE_SOURCES and r.get("license") in OPENVERSE_HERO_LICENSES]
    return {"results": results}


def search(query: str, source: str, get: HttpGet = http_get) -> tuple[list[dict], int]:
    """Usable candidates for a free-text query, and how many results were hidden."""
    if source == "commons":
        data = get(COMMONS_API, {
            **COMMONS_PROPS, "generator": "search", "gsrsearch": f"filetype:bitmap {query}",
            "gsrnamespace": "6", "gsrlimit": "40",
        })
        found = commons_candidates(data, (0.0, 0.0))
    elif source == "openverse":
        data = get(f"{OPENVERSE_API}/images/", {
            "q": query, "license": ",".join(OPENVERSE_HERO_LICENSES), "mature": "false",
            "aspect_ratio": "wide", "size": "large", "page_size": "40",
        })
        found = openverse_candidates(_openverse_usable(data))
    else:
        raise ValueError(source)
    usable = [c for c in found if problem(c) is None]
    return usable, len(found) - len(usable)


def lookup(candidate_id: str, get: HttpGet = http_get) -> dict | None:
    """Re-read one search result from its source by id, so the credit and
    image URL come from Commons / Openverse, never from the client."""
    kind, _, key = candidate_id.partition(":")
    if kind == "commons" and key.isdigit():
        found = commons_candidates(get(COMMONS_API, {**COMMONS_PROPS, "pageids": key}), (0.0, 0.0))
    elif kind == "openverse" and re.fullmatch(r"[0-9a-f-]{36}", key):
        item = get(f"{OPENVERSE_API}/images/{key}/", {})
        found = openverse_candidates(_openverse_usable({"results": [item] if item else []}))
    else:
        return None
    return next((c for c in found if c["id"] == candidate_id), None)
