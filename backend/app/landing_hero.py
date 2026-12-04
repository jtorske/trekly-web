"""The landing hero rotation: photo rules, renditions and where candidates come from.

Reuses the trail photo pipeline (app/trail_photos.py) for decoding untrusted
images, WebP encoding, allowlisted downloads and Storage, and the photo
search script's Commons / Openverse parsers and subject filters
(scripts/find_trail_photos.py), so the same licence rules and credit
cleanup apply. Hero-specific rules on top:

- licences: CC0, CC BY and CC BY-SA only (no public-domain marks, no
  stock-site licences);
- landscape (the search's aspect range) and at least MIN_WIDTH px wide;
- three WebP renditions: full (<= FULL_WIDTH, under MAX_FULL_BYTES),
  medium and small, stored in the public trail-photos bucket under landing/.
"""

import json
import re
import urllib.error
import urllib.parse
import urllib.request
import uuid
from dataclasses import dataclass
from typing import Callable

from app.photo_credit import is_junk_credit
from app.trail_photos import (
    MEDIUM_WIDTH,
    THUMB_WIDTH,
    USER_AGENT,
    PhotoError,
    _resized,
    _webp,
    decode_image,
    fetch_urls,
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
FULL_WIDTH = 1920
MAX_FULL_BYTES = 400 * 1024
# Each step down if the full rendition is still over MAX_FULL_BYTES.
FULL_QUALITIES = (80, 72, 64, 56)
MIN_WIDTH = 2000
# What a downloaded copy must still have: Commons originals over 1920 px are
# fetched as 1920 px thumbnails (trail_photos.fetch_urls), which is our full size.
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

@dataclass(frozen=True)
class HeroRenditions:
    full: bytes
    medium: bytes
    small: bytes
    width: int
    height: int


def make_renditions(data: bytes, min_width: int = MIN_FETCHED_WIDTH) -> HeroRenditions:
    """Untrusted image bytes -> three WebP renditions (metadata dropped).

    The full one is at most FULL_WIDTH wide and under MAX_FULL_BYTES: the
    quality steps down, then the width, until it fits."""
    image = decode_image(data, draft_width=FULL_WIDTH)
    if image.width < min_width:
        raise PhotoError(f"The image is {image.width}px wide; the hero needs at least {min_width}px.")
    if not MIN_ASPECT <= image.width / image.height <= MAX_ASPECT:
        raise PhotoError("Hero photos must be landscape (about 5:4 to 12:5).")
    width = FULL_WIDTH
    while True:
        full_image = _resized(image, width)
        for quality in FULL_QUALITIES:
            full = _webp(full_image, quality)
            if len(full) <= MAX_FULL_BYTES:
                return HeroRenditions(
                    full=full,
                    medium=_webp(_resized(image, MEDIUM_WIDTH)),
                    small=_webp(_resized(image, THUMB_WIDTH)),
                    width=full_image.width,
                    height=full_image.height,
                )
        if width <= 1280:
            raise PhotoError("Couldn't get this photo under 400 KB; it's very detailed. Try another.")
        width -= 160


def new_paths() -> tuple[str, str, str]:
    name = uuid.uuid4()
    return tuple(f"{PREFIX}{name}-{size}.webp" for size in ("full", "medium", "small"))  # type: ignore[return-value]


def renditions_for(candidate: dict, fetch: Callable[[str], bytes]) -> HeroRenditions:
    """Download a candidate (lightest URL first, trail_photos.fetch_urls) and
    make its renditions; SourceBusy from the fetch propagates."""
    last: PhotoError | None = None
    for url in fetch_urls(candidate):
        try:
            return make_renditions(fetch(url))
        except PhotoError as error:
            last = error  # try the next URL (the original after a thumbnail)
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
