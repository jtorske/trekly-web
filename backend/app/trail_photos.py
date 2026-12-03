"""Trail photo processing and storage.

Approved candidates and the owner's own uploads go through the same steps:
decode with Pillow (untrusted input: size- and pixel-capped), apply the EXIF
orientation, convert to sRGB, and re-encode as two WebP files, a hero and a
thumbnail. Re-encoding drops all metadata, including any GPS location.

Files go to the public trail-photos bucket through the Storage API with the
service-role key, the one place the backend holds it. The bucket has no
client write policies, so this module is the only writer; callers must have
checked PHOTO_ADMIN_USER_IDS first (see app/routers/admin_trail_photos.py).

Environment:
    SUPABASE_URL               project URL (also used for public file URLs)
    SUPABASE_SERVICE_ROLE_KEY  for uploads and deletes only
"""

import io
import json
import os
import platform
import re
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from dataclasses import dataclass
from uuid import UUID

from PIL import Image, ImageCms, ImageOps, UnidentifiedImageError

BUCKET = "trail-photos"
HERO_WIDTH = 1600
# For phones: a 412 px screen at 2-2.6x needs ~800-1070 px, well short of the hero.
MEDIUM_WIDTH = 1000
THUMB_WIDTH = 640
# Smallest source we publish; the search script asks for more (--min-width).
MIN_SOURCE_WIDTH = 1000
MAX_SOURCE_BYTES = 40 * 1024 * 1024
MAX_SOURCE_PIXELS = 80_000_000
WEBP_QUALITY = 80
ACCEPTED_FORMATS = {"JPEG", "PNG", "WEBP", "MPO"}
# Candidate images are only fetched from these hosts (Commons originals, the
# Flickr copies Openverse links to, Pexels' image CDN), or from our own
# bucket's candidates/ folder (Pixabay copies: its links expire), so an
# approve request can't make the server fetch an arbitrary URL.
FETCH_HOSTS = ("upload.wikimedia.org", "live.staticflickr.com", ".staticflickr.com", "images.pexels.com")
# Where load_photo_candidates.py keeps copies of candidates whose source links expire.
CANDIDATE_PREFIX = "candidates/"
# Wikimedia's User-Agent policy: tool name/version, a way to reach us, the library.
USER_AGENT = (
    "TreklyPhotoPublisher/1.0 (https://trekly.ca; jtorske27@gmail.com) "
    f"python-urllib/{platform.python_version()}"
)
# Commons originals can be 20+ MB; a 1920px thumbnail is plenty for a 1600px
# hero, far lighter on Wikimedia, and safe in a 512 MB container.
COMMONS_THUMB_WIDTH = 1920
# The API adds tracking parameters ("?utm_source=commons.wikimedia.org..."); they're ignored.
COMMONS_ORIGINAL = re.compile(r"^https://upload\.wikimedia\.org/wikipedia/commons/(?!thumb/)([0-9a-f]/[0-9a-f]{2})/([^/?#]+)(?:[?#].*)?$")
# A source asking us to wait at most this long is retried once, within the request.
RETRY_WITHIN_S = 5


class PhotoError(ValueError):
    """The image can't be used; the message is safe to show the admin."""


class SourceBusy(RuntimeError):
    """The image host is rate limiting us (Render's IP is shared); try later."""

    def __init__(self, retry_after: int):
        super().__init__(f"The image source is busy; try again in {retry_after} seconds.")
        self.retry_after = retry_after


class StorageError(RuntimeError):
    pass


@dataclass(frozen=True)
class ProcessedPhoto:
    hero: bytes
    thumb: bytes
    hero_width: int
    hero_height: int
    # None when the hero is MEDIUM_WIDTH or narrower: it would be the same picture.
    medium: bytes | None = None


# ---------------------------------------------------------------- processing

def _to_srgb(image: Image.Image) -> Image.Image:
    profile = image.info.get("icc_profile")
    if profile:
        try:
            source = ImageCms.ImageCmsProfile(io.BytesIO(profile))
            converted = ImageCms.profileToProfile(image, source, ImageCms.createProfile("sRGB"), outputMode="RGB")
            if converted is not None:
                return converted
        except (ImageCms.PyCMSError, OSError):
            pass
    return image.convert("RGB")


def _resized(image: Image.Image, width: int) -> Image.Image:
    if image.width <= width:
        return image.copy()
    height = max(1, round(image.height * width / image.width))
    return image.resize((width, height), Image.Resampling.LANCZOS)


def _webp(image: Image.Image, quality: int = WEBP_QUALITY) -> bytes:
    out = io.BytesIO()
    # No exif/icc arguments: the file carries pixels only.
    image.save(out, "WEBP", quality=quality, method=6)
    return out.getvalue()


def decode_image(data: bytes, draft_width: int = HERO_WIDTH) -> Image.Image:
    """Untrusted bytes -> an upright sRGB image, size- and pixel-capped.

    JPEGs decode at a reduced scale when that still covers `draft_width`
    twice over, so a 40-megapixel original never fills memory. Also used
    for the landing hero (app/landing_hero.py)."""
    if len(data) > MAX_SOURCE_BYTES:
        raise PhotoError("That image is over 40 MB.")
    try:
        with Image.open(io.BytesIO(data)) as probe:
            if probe.format not in ACCEPTED_FORMATS:
                raise PhotoError("Use a JPEG, PNG or WebP image.")
            if probe.width * probe.height > MAX_SOURCE_PIXELS:
                raise PhotoError("That image has too many pixels to process.")
            probe.verify()
        with Image.open(io.BytesIO(data)) as image:
            image.draft("RGB", (draft_width * 2, draft_width * 2))
            image.load()
            image = ImageOps.exif_transpose(image)
            return _to_srgb(image)
    except (UnidentifiedImageError, Image.DecompressionBombError, OSError, SyntaxError) as error:
        raise PhotoError("That file isn't an image we can read.") from error


def process_image(data: bytes) -> ProcessedPhoto:
    image = decode_image(data)
    if image.width < MIN_SOURCE_WIDTH:
        raise PhotoError(f"The image is {image.width}px wide; trail photos need at least {MIN_SOURCE_WIDTH}px.")
    if image.width <= image.height:
        raise PhotoError("Trail photos must be landscape (wider than tall).")
    hero = _resized(image, HERO_WIDTH)
    return ProcessedPhoto(
        hero=_webp(hero),
        thumb=_webp(_resized(image, THUMB_WIDTH)),
        hero_width=hero.width,
        hero_height=hero.height,
        medium=_webp(_resized(image, MEDIUM_WIDTH)) if hero.width > MEDIUM_WIDTH else None,
    )


def medium_from_hero(hero: bytes) -> bytes | None:
    """A medium rendition made from a stored hero (our own WebP), or None when
    the hero isn't wider than MEDIUM_WIDTH. For photos approved before the
    medium size existed (scripts/trail_photo_medium.py)."""
    with Image.open(io.BytesIO(hero)) as image:
        if image.format != "WEBP":
            raise PhotoError("Stored heroes are WebP; this isn't one.")
        image.load()
        if image.width <= MEDIUM_WIDTH:
            return None
        return _webp(_resized(image.convert("RGB"), MEDIUM_WIDTH))


def medium_path_for(hero_path: str) -> str:
    """`{trail_id}/{uuid}-hero.webp` -> `{trail_id}/{uuid}-medium.webp`."""
    if not hero_path.endswith("-hero.webp"):
        raise ValueError(f"not a hero path: {hero_path}")
    return hero_path[: -len("-hero.webp")] + "-medium.webp"


POST_PHOTO_MIN_WIDTH = 600
POST_PHOTO_PREFIX = "posts/"


def process_post_photo(data: bytes) -> tuple[bytes, int, int]:
    """A photo for a Trekly post: the same checks and re-encoding as a trail
    photo (no metadata survives), any orientation, at most HERO_WIDTH wide.
    Returns the WebP bytes and its size."""
    if len(data) > MAX_SOURCE_BYTES:
        raise PhotoError("That image is over 40 MB.")
    try:
        with Image.open(io.BytesIO(data)) as probe:
            if probe.format not in ACCEPTED_FORMATS:
                raise PhotoError("Use a JPEG, PNG or WebP image.")
            if probe.width * probe.height > MAX_SOURCE_PIXELS:
                raise PhotoError("That image has too many pixels to process.")
            probe.verify()
        with Image.open(io.BytesIO(data)) as image:
            image.draft("RGB", (HERO_WIDTH * 2, HERO_WIDTH * 2))
            image.load()
            image = _to_srgb(ImageOps.exif_transpose(image))
    except (UnidentifiedImageError, Image.DecompressionBombError, OSError, SyntaxError) as error:
        raise PhotoError("That file isn't an image we can read.") from error
    if image.width < POST_PHOTO_MIN_WIDTH:
        raise PhotoError(f"The image is {image.width}px wide; post photos need at least {POST_PHOTO_MIN_WIDTH}px.")
    out = _resized(image, HERO_WIDTH)
    return _webp(out), out.width, out.height


def new_post_photo_path() -> str:
    return f"{POST_PHOTO_PREFIX}{uuid.uuid4()}.webp"


# ---------------------------------------------------------------- fetching

def is_candidate_copy(url: str) -> bool:
    """A candidate copy in our own bucket (candidates/...), under SUPABASE_URL."""
    base = public_photo_url(CANDIDATE_PREFIX)
    return bool(os.getenv("SUPABASE_URL")) and url.startswith(base) and ".." not in url and "?" not in url


def allowed_fetch_url(url: str) -> bool:
    parts = urllib.parse.urlsplit(url)
    host = (parts.hostname or "").lower()
    if is_candidate_copy(url):
        return True
    return parts.scheme == "https" and any(host == h or (h.startswith(".") and host.endswith(h)) for h in FETCH_HOSTS)


class _AllowlistRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not allowed_fetch_url(newurl):
            raise PhotoError("The image source redirected somewhere unexpected.")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _retry_after(error: urllib.error.HTTPError) -> int:
    try:
        return max(1, int(error.headers.get("Retry-After") or 60))
    except ValueError:  # an HTTP date: don't parse it, just wait a minute
        return 60


def fetch_image(url: str, sleep=time.sleep) -> bytes:
    """Download a candidate image from an allowlisted host, capped in size.

    A 429/503 with a short Retry-After is retried once; a longer one raises
    SourceBusy so the admin sees when to try again (the server never waits).
    """
    if not allowed_fetch_url(url):
        raise PhotoError("That image isn't hosted on Wikimedia Commons, Flickr, Pexels or our own storage.")
    opener = urllib.request.build_opener(_AllowlistRedirects)
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    for attempt in (1, 2):
        try:
            with opener.open(request, timeout=60) as response:
                data = response.read(MAX_SOURCE_BYTES + 1)
            break
        except urllib.error.HTTPError as error:
            if error.code in (429, 503):
                wait = _retry_after(error)
                if attempt == 1 and wait <= RETRY_WITHIN_S:
                    sleep(wait)
                    continue
                raise SourceBusy(wait) from None
            raise PhotoError(f"The source didn't return the image (HTTP {error.code}).") from None
        except (urllib.error.URLError, TimeoutError) as error:
            raise PhotoError("Couldn't download the image from its source. Try again shortly.") from error
    if len(data) > MAX_SOURCE_BYTES:
        raise PhotoError("That image is over 40 MB.")
    return data


def fetch_urls(candidate: dict) -> list[str]:
    """Where to download a candidate from, lightest first: a Commons original
    is fetched as a 1920px thumbnail when it's wider than that, with the
    original as the fallback."""
    url, width = candidate["image_url"], candidate.get("width") or 0
    match = COMMONS_ORIGINAL.match(url)
    if match and width > COMMONS_THUMB_WIDTH:
        path, name = match.groups()
        thumb = f"https://upload.wikimedia.org/wikipedia/commons/thumb/{path}/{name}/{COMMONS_THUMB_WIDTH}px-{name}"
        return [thumb, url]
    return [url]


# ---------------------------------------------------------------- storage

def public_photo_url(path: str) -> str:
    base = os.getenv("SUPABASE_URL", "").rstrip("/")
    return f"{base}/storage/v1/object/public/{BUCKET}/{path}"


def new_paths(trail_id: UUID) -> tuple[str, str]:
    name = uuid.uuid4()
    return f"{trail_id}/{name}-hero.webp", f"{trail_id}/{name}-thumb.webp"


class PhotoStorage:
    """The trail-photos bucket, written with the service-role key.

    The key is read only by storage_from_env() and lives only in this
    object's request headers. It is never logged or put in an error: a
    failed request raises StorageError carrying just the HTTP status, with
    the original exception dropped (`from None`), since a server could echo
    request headers in its error body.
    """

    def __init__(self, supabase_url: str, service_key: str, bucket: str = BUCKET):
        self.base = f"{supabase_url.rstrip('/')}/storage/v1/object"
        # trail-photos, except for the labeled-account scripts' avatars.
        self.bucket = bucket
        # A closure, not an attribute: dumping the object (vars(), an error
        # tracker capturing locals) shows a function, never the key.
        self._auth_headers = lambda: {"Authorization": f"Bearer {service_key}", "apikey": service_key}

    def __repr__(self) -> str:
        return f"PhotoStorage({self.base!r})"

    def _send(self, url: str, data: bytes, method: str, headers: dict[str, str]) -> None:
        request = urllib.request.Request(url, data=data, method=method, headers={**self._auth_headers(), "User-Agent": USER_AGENT, **headers})
        status = None
        try:
            with urllib.request.urlopen(request, timeout=60):
                return
        except urllib.error.HTTPError as error:
            status = error.code
        except (urllib.error.URLError, TimeoutError, OSError):
            pass
        raise StorageError(f"Storage request failed ({f'HTTP {status}' if status else 'no response'}).") from None

    def upload(self, path: str, data: bytes, upsert: bool = False, content_type: str = "image/webp") -> None:
        self._send(f"{self.base}/{self.bucket}/{path}", data, "POST",
                   {"Content-Type": content_type, "x-upsert": "true" if upsert else "false",
                    "cache-control": "max-age=31536000"})

    def _fetch(self, request: urllib.request.Request, limit: int) -> tuple[bytes, str]:
        status = None
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                data = response.read(limit + 1)
                if len(data) > limit:
                    raise StorageError("Storage object is too large.")
                return data, response.headers.get("Content-Type", "application/octet-stream")
        except urllib.error.HTTPError as error:
            status = error.code
        except (urllib.error.URLError, TimeoutError, OSError):
            pass
        raise StorageError(f"Storage request failed ({f'HTTP {status}' if status else 'no response'}).") from None

    def download(self, path: str, limit: int = 10 * 1024 * 1024) -> tuple[bytes, str]:
        """An object's bytes and content type (private buckets too)."""
        request = urllib.request.Request(
            f"{self.base}/authenticated/{self.bucket}/{urllib.parse.quote(path)}",
            headers={**self._auth_headers(), "User-Agent": USER_AGENT},
        )
        return self._fetch(request, limit)

    def signed_url(self, path: str, seconds: int = 600) -> str:
        """A short-lived link to a private object, for the admin area."""
        request = urllib.request.Request(
            f"{self.base}/sign/{self.bucket}/{urllib.parse.quote(path)}",
            data=json.dumps({"expiresIn": seconds}).encode(),
            method="POST",
            headers={**self._auth_headers(), "User-Agent": USER_AGENT, "Content-Type": "application/json"},
        )
        body, _ = self._fetch(request, 64 * 1024)
        try:
            signed = json.loads(body).get("signedURL")
        except (ValueError, AttributeError):
            signed = None
        if not isinstance(signed, str) or not signed:
            raise StorageError("Storage didn't return a signed link.")
        # signedURL is relative to /storage/v1.
        root = self.base.removesuffix("/object")
        return f"{root}{signed}" if signed.startswith("/") else signed

    def delete(self, paths: list[str]) -> None:
        if not paths:
            return
        self._send(f"{self.base}/{self.bucket}", json.dumps({"prefixes": paths}).encode(), "DELETE",
                   {"Content-Type": "application/json"})


def storage_from_env(bucket: str = BUCKET) -> PhotoStorage | None:
    url, key = os.getenv("SUPABASE_URL"), os.getenv("SUPABASE_SERVICE_ROLE_KEY")
    return PhotoStorage(url, key, bucket) if url and key else None
