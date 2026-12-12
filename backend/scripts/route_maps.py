"""Route-map images: a trail's stored route drawn on Trekly's topo style.

For trails with no photo (none found, or all rejected on /admin/photos) the
site shows these instead of the plain topo background. Each image has the
terrain's real contour lines and a faint hillshade around the route (NRCan
MRDEM-30), the route line from catalog_data/trail_routes.json (OpenStreetMap),
and the trailhead and high point marked, in the cream and green palette.
The trail name is not drawn into the image: the page lays it over the image
the same way it does on the topo fallback, so it stays sharp at every size
and isn't repeated where the name already sits beside the thumbnail.

Images are WebP at the photo sizes (hero 1600 px wide, thumbnail 640 px),
1.6:1, with the route kept inside the area every crop shows (the trail page
crops the hero to 16:7 on desktop and 3:2 on phones).

Two steps, run from backend/:

    python scripts/route_maps.py render --out ../route-maps --font-dir path/to/fonts
    python scripts/route_maps.py upload ../route-maps --dry-run
    python scripts/route_maps.py upload ../route-maps --confirm-host <db host>

`render` draws every trail with a stored route (or --only "Name|AB" ...) into
--out, with a manifest.json; it needs rasterio (requirements-dev.txt) and the
Fraunces Italic and DM Sans variable fonts (Google Fonts, OFL) in --font-dir.
`upload` matches trails in the target database by name and province, uploads
new or changed images to the trail-photos bucket (SUPABASE_URL and
SUPABASE_SERVICE_ROLE_KEY) and writes trail_route_maps rows; old files are
deleted after the new rows are committed. Writing anywhere but a local
database also needs --confirm-host matching the DATABASE_URL host.

Map data © OpenStreetMap contributors (ODbL). Elevation: MRDEM-30, Natural
Resources Canada, Open Government Licence - Canada. The trail page credits
both under a route-map hero.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import math
import os
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

BACKEND = Path(__file__).resolve().parents[1]
sys.path.append(str(BACKEND))

ROUTES = BACKEND / "catalog_data" / "trail_routes.json"
WINTER = BACKEND / "catalog_data" / "trail_winter.json"
MRDEM = "/vsicurl/https://canelevation-dem.s3.ca-central-1.amazonaws.com/mrdem-30/mrdem-30-dtm.tif"
LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}
# Bump when the drawing changes, so every map is redrawn and re-uploaded.
# Style 2 (2026-11-25): validated routes only, plus a ~1000 px medium.
STYLE_VERSION = 2
NETWORK_STYLE_VERSION = 3
# The database keeps hashes and paths to 12 hex characters (check
# constraints), so the style isn't marked in them: the API always offers the
# medium, which holds since the style-2 upload redrew every map.

# frontend/app/globals.css
CREAM = (254, 250, 224)
OLIVE = (96, 108, 56)
DARK_OLIVE = (40, 54, 24)
RUST = (188, 108, 37)
# The topo fallback's frame: olive 10% over cream.
PAPER = tuple(round(c * 0.9 + o * 0.1) for c, o in zip(CREAM, OLIVE))
# Sea: a cooler, deeper wash of the same greens.
WATER = (196, 205, 178)

# The winter theme (frontend globals.css under data-season="winter", agreed
# with the theme session 2026-12-03): navy page, white contours at 11% with
# index lines twice as wide, white route, Trekly orange high point.
NAVY = (15, 29, 51)          # --color-cream in winter (#0f1d33)
NAVY_RAISED = (23, 41, 74)   # --surface (#17294a): the sea
SNOW = (238, 243, 248)       # --color-dark-olive in winter (#eef3f8)
WINTER_ORANGE = (240, 138, 60)  # --color-rust (#f08a3c)

# What each style draws with: background, hillshade, sea, contours (rgb,
# index alpha, minor alpha), route casing and core, high-point fill, label ink and halo.
PALETTES = {
    "summer": {"paper": PAPER, "shade": DARK_OLIVE, "shade_k": 1.0, "water": WATER, "contour": DARK_OLIVE,
               "index_a": 0.30, "minor_a": 0.20, "casing": CREAM, "core": DARK_OLIVE, "peak": RUST,
               "ink": DARK_OLIVE, "halo": CREAM},
    "winter": {"paper": NAVY, "shade": (3, 9, 20), "shade_k": 1.6, "water": NAVY_RAISED, "contour": (255, 255, 255),
               "index_a": 0.16, "minor_a": 0.11, "casing": NAVY, "core": SNOW, "peak": WINTER_ORANGE,
               "ink": SNOW, "halo": NAVY},
}

HERO = (1600, 1000)
MEDIUM = (1000, 625)  # the hero downscaled, for phones
THUMB = (640, 400)
SS = 2  # drawn at 2x, then downsampled: smooth lines without a vector renderer
WEBP_QUALITY = 86

# Where the route may go, as fractions of the image: inside the 16:7 and 3:2
# crops, and clear of the bottom-left corner where the page writes the name.
ROUTE_BOX = {"hero": (0.10, 0.19, 0.90, 0.70), "thumb": (0.12, 0.12, 0.88, 0.66)}
MIN_SPAN_M = 2500  # a short trail still shows some country around it


# ---------------------------------------------------------------- routes

def winter_listed(path: Path = WINTER) -> set[tuple[str, str]]:
    """(name, province) of trails listed for winter use: they get a winter-styled copy."""
    entries = json.loads(path.read_text(encoding="utf-8"))["trails"]
    return {(e["name"], e["province_code"]) for e in entries if e.get("winter_activities")}


def save_medium(hero_file: Path, medium_file: Path) -> tuple[int, int]:
    """The ~1000 px rendition of a hero; returns the hero's size."""
    with Image.open(hero_file) as hero:
        buffer = io.BytesIO()
        hero.convert("RGB").resize(MEDIUM, Image.Resampling.LANCZOS).save(buffer, "WEBP", quality=WEBP_QUALITY, method=6)
        medium_file.write_bytes(buffer.getvalue())
        return hero.size

def drawable_routes(path: Path = ROUTES) -> list[dict]:
    """Trails whose route passed validation (scripts/route_lines.py): a
    GeoJSON line with a source record. The rest get no route map."""
    from app.route_lines import line_of, network_features

    data = json.loads(path.read_text(encoding="utf-8"))
    out = []
    for key, entry in data["trails"].items():
        route = entry.get("route") or {}
        network = entry.get("network") or {}
        if not (route.get("geojson") and route.get("source")):
            if network.get("geojson") and network.get("source"):
                # A ski trail network: drawn by render_network (difficulty colours,
                # context, legend), the trailhead marked, no high point.
                features = network_features(network["geojson"])
                if features:
                    out.append({"key": key, "name": entry["name"], "province_code": entry["province_code"],
                                "route": {"features": features, "context": network.get("context") or {},
                                          "line": [p for f in features for p in f["line"]],
                                          "trailhead": network.get("trailhead")}})
            continue
        line = line_of(route["geojson"])
        if len(line) >= 2:
            out.append({"key": key, "name": entry["name"], "province_code": entry["province_code"],
                        "route": {**route, "line": line}})
    return sorted(out, key=lambda t: t["key"])


def route_hash(route: dict) -> str:
    payload = json.dumps({
        "line": [p[:2] for p in route["line"]],
        **({"network": hashlib.sha256(json.dumps([route["features"], route.get("context")], sort_keys=True)
                                      .encode()).hexdigest(), "network_style": NETWORK_STYLE_VERSION}
           if route.get("features") else {}),
        "trailhead": (route.get("trailhead") or [])[:2],
        "high_point": (route.get("high_point") or [])[:2],
        "style": STYLE_VERSION, "hero": HERO, "medium": MEDIUM, "thumb": THUMB,
    }, separators=(",", ":"))
    return hashlib.sha256(payload.encode()).hexdigest()[:12]


# ---------------------------------------------------------------- terrain

class Terrain:
    """MRDEM-30 (EPSG:3979, metres) read by window over HTTP."""

    def __init__(self, url: str = MRDEM):
        import rasterio

        self._env = rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", CPL_VSIL_CURL_ALLOWED_EXTENSIONS=".tif",
                                 GDAL_HTTP_MAX_RETRY="4", GDAL_HTTP_RETRY_DELAY="2")
        self._env.__enter__()
        self.dataset = rasterio.open(url)

    def project(self, lonlat: list[tuple[float, float]]) -> np.ndarray:
        from rasterio.warp import transform

        xs, ys = transform("EPSG:4326", self.dataset.crs, [p[0] for p in lonlat], [p[1] for p in lonlat])
        return np.column_stack([xs, ys])

    def grid(self, bounds: tuple[float, float, float, float], shape: tuple[int, int]) -> np.ndarray:
        """Elevations over (west, south, east, north) at shape (rows, cols); NaN where missing."""
        from rasterio.enums import Resampling
        from rasterio.windows import from_bounds

        window = from_bounds(*bounds, transform=self.dataset.transform)
        data = self.dataset.read(1, window=window, out_shape=shape, resampling=Resampling.bilinear,
                                 boundless=True, fill_value=self.dataset.nodata if self.dataset.nodata is not None else -9999)
        z = data.astype(np.float64)
        nodata = self.dataset.nodata
        z[(z <= -1000) | ((z == nodata) if nodata is not None else False)] = np.nan
        return z


def smooth(z: np.ndarray, radius: int = 1) -> np.ndarray:
    """Box blur that ignores NaN cells."""
    if radius < 1:
        return z
    valid = ~np.isnan(z)
    filled = np.where(valid, z, 0.0)
    k = 2 * radius + 1

    def blur(a):
        padded = np.pad(a, radius, mode="edge")
        c = padded.cumsum(0).cumsum(1)
        c = np.pad(c, ((1, 0), (1, 0)))
        return (c[k:, k:] - c[:-k, k:] - c[k:, :-k] + c[:-k, :-k])

    total, count = blur(filled), blur(valid.astype(np.float64))
    with np.errstate(invalid="ignore", divide="ignore"):
        out = total / count
    out[~valid] = np.nan
    return out


def contour_interval(relief: float) -> int:
    """About 25-40 lines across the map, on a round interval."""
    for step in (5, 10, 20, 25, 50, 100, 200):
        if relief / step <= 40:
            return step
    return 250


def hillshade(z: np.ndarray, cell_m: float) -> np.ndarray:
    """0 (shadow) .. 1 (lit), light from the north-west."""
    filled = np.where(np.isnan(z), np.nanmean(z), z)
    dy, dx = np.gradient(filled, cell_m)
    slope = np.arctan(np.hypot(dx, dy) * 1.4)
    aspect = np.arctan2(-dx, dy)
    az, alt = math.radians(315), math.radians(45)
    shade = np.sin(alt) * np.cos(slope) + np.cos(alt) * np.sin(slope) * np.cos(az - aspect)
    return np.clip(shade, 0, 1)


# ---------------------------------------------------------------- drawing

def frame(points: np.ndarray, size: tuple[int, int], box: tuple[float, float, float, float]):
    """Map bounds (west, south, east, north) in metres and metres per pixel,
    so the route fits `box` (fractions of the image) and is centred in it."""
    w, h = size
    bx0, by0, bx1, by1 = box
    (x0, y0), (x1, y1) = points.min(0), points.max(0)
    span_x, span_y = max(x1 - x0, MIN_SPAN_M * (bx1 - bx0)), max(y1 - y0, MIN_SPAN_M * (bx1 - bx0) * h / w)
    mpp = max(span_x / ((bx1 - bx0) * w), span_y / ((by1 - by0) * h))
    # Centre the route in the box, then extend to the whole image.
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    box_cx, box_cy = (bx0 + bx1) / 2 * w, (by0 + by1) / 2 * h
    west = cx - box_cx * mpp
    north = cy + box_cy * mpp
    return (west, north - h * mpp, west + w * mpp, north), mpp


def to_pixels(points: np.ndarray, bounds, mpp: float, scale: float) -> list[tuple[float, float]]:
    west, _, _, north = bounds
    return [((x - west) / mpp * scale, (north - y) / mpp * scale) for x, y in points]


def polyline(draw: ImageDraw.ImageDraw, pts, fill, width: float):
    if len(pts) < 2:
        return
    draw.line(pts, fill=fill, width=max(1, round(width)), joint="curve")
    r = width / 2
    for x, y in (pts[0], pts[-1]):
        draw.ellipse((x - r, y - r, x + r, y + r), fill=fill)


def font(font_dir: Path, name: str, size: int, weight: int) -> ImageFont.FreeTypeFont:
    f = ImageFont.truetype(str(font_dir / name), size)
    try:
        axes = f.get_variation_axes()
        values = []
        for axis in axes:
            label = axis["name"].decode() if isinstance(axis["name"], bytes) else axis["name"]
            values.append(weight if label.lower() == "weight" else min(max(size, axis["minimum"]), axis["maximum"])
                          if label.lower().startswith("optical") else axis["default"])
        f.set_variation_by_axes(values)
    except OSError:
        pass
    return f


def dense_points(pts, step):
    """Points every `step` pixels along a polyline (for clearance checks)."""
    out = []
    for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
        n = max(1, int(math.hypot(x1 - x0, y1 - y0) // step))
        out += [(x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n) for i in range(n)]
    return np.array(out + [pts[-1]])


def place_label(draw, f, text, xy, route, taken, size):
    """The first spot beside a marker whose box clears the route, the image
    edge and other labels: right, left, above, below, then the diagonals.
    Falls back to the spot with the most room."""
    x, y = xy
    left, top, right, bottom = draw.textbbox((0, 0), text, font=f, anchor="lm", stroke_width=f.size // 6)
    tw, th = right - left, bottom - top
    gap = f.size * 1.05
    spots = [(x + gap, y), (x - gap - tw, y), (x - tw / 2, y - gap * 1.3), (x - tw / 2, y + gap * 1.3),
             (x + gap * 0.8, y - gap), (x + gap * 0.8, y + gap), (x - gap * 0.8 - tw, y - gap), (x - gap * 0.8 - tw, y + gap)]
    best, best_room = None, -1.0
    margin = f.size * 0.8
    for sx, sy in spots:
        box = (sx, sy - th / 2, sx + tw, sy + th / 2)
        if box[0] < margin or box[2] > size[0] - margin or box[1] < margin or box[3] > size[1] - margin:
            continue
        if any(not (box[2] < b[0] or box[0] > b[2] or box[3] < b[1] or box[1] > b[3]) for b in taken):
            continue
        # Distance from the box to the nearest route point.
        dx = np.maximum(np.maximum(box[0] - route[:, 0], 0), route[:, 0] - box[2])
        dy = np.maximum(np.maximum(box[1] - route[:, 1], 0), route[:, 1] - box[3])
        room = float(np.min(np.hypot(dx, dy))) if len(route) else 1e9
        if room >= f.size * 0.6:
            return box
        if room > best_room:
            best, best_room = box, room
    return best


def label(draw, xy, text, f, anchor, pal=PALETTES["summer"]):
    draw.text(xy, text, font=f, fill=pal["ink"] + (255,), anchor=anchor, stroke_width=max(2, f.size // 6),
              stroke_fill=pal["halo"] + (235,))


def render(trail: dict, terrain: Terrain, variant: str, font_dir: Path, style: str = "summer") -> bytes:
    pal = PALETTES[style]
    size = HERO if variant == "hero" else THUMB
    w, h = size
    W, H = w * SS, h * SS
    route = trail["route"]
    line = terrain.project([(p[1], p[0]) for p in route["line"]])
    bounds, mpp = frame(line, size, ROUTE_BOX[variant])

    # Terrain grid: about 3 image pixels per cell (finer is noise at this scale).
    cols = max(120, w // 3)
    rows = round(cols * h / w)
    z = terrain.grid(bounds, (rows, cols))
    cell_m = (bounds[2] - bounds[0]) / cols

    image = Image.new("RGBA", (W, H), pal["paper"] + (255,))
    if np.isfinite(z).any():
        shade = hillshade(smooth(z, 1), cell_m)
        dark = np.clip(0.78 - shade, 0, 1) * (0.20 if variant == "hero" else 0.24) * pal["shade_k"]
        alpha = Image.fromarray(np.nan_to_num(dark * 255).astype(np.uint8), "L").resize((W, H), Image.Resampling.BICUBIC)
        alpha = alpha.filter(ImageFilter.GaussianBlur(SS * 1.5))
        layer = Image.new("RGBA", (W, H), pal["shade"] + (0,))
        layer.putalpha(alpha)
        image = Image.alpha_composite(image, layer)

        # Sea (at or below sea level, or no land data offshore): a cool olive wash.
        sea = np.where(np.isnan(z) | (z <= 0.5), 255, 0).astype(np.uint8)
        if sea.any():
            mask = Image.fromarray(sea, "L").resize((W, H), Image.Resampling.BILINEAR).filter(ImageFilter.GaussianBlur(SS))
            water = Image.new("RGBA", (W, H), pal["water"] + (0,))
            water.putalpha(mask.point(lambda v: round(v * 0.55)))
            image = Image.alpha_composite(image, water)

        import contourpy

        # Long routes cover a lot of country: smooth more so the lines read as terrain, not noise.
        zs = smooth(z, 2 if mpp < 15 else 3)
        lo, hi = np.nanmin(zs), np.nanmax(zs)
        step = contour_interval(hi - lo)
        generator = contourpy.contour_generator(z=np.where(np.isnan(zs), lo - 1000, zs))
        lines = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        draw = ImageDraw.Draw(lines)
        sx, sy = W / (cols - 1), H / (rows - 1)
        minor_w, index_w = (1.3, 2.6) if variant == "hero" else (1.0, 2.0)
        # No contours at or below sea level (the coastline is the water's edge).
        for level in np.arange(max(math.ceil(lo / step) * step, step), hi, step):
            index = round(level / step) % 5 == 0
            colour = pal["contour"] + (round(255 * (pal["index_a"] if index else pal["minor_a"])),)
            for seg in generator.lines(level):
                if len(seg) < 3:
                    continue
                pts = [(x * sx, y * sy) for x, y in seg]
                draw.line(pts, fill=colour, width=round((index_w if index else minor_w) * SS), joint="curve")
        image = Image.alpha_composite(image, lines)

    draw = ImageDraw.Draw(image)
    pts = to_pixels(line, bounds, mpp, SS)
    casing, core = (12, 6) if variant == "hero" else (8, 4.2)
    polyline(draw, pts, pal["casing"] + (255,), casing * SS)
    polyline(draw, pts, pal["core"] + (255,), core * SS)

    marks = []
    for kind in ("high_point", "trailhead"):  # trailhead on top
        point = route.get(kind)
        if point:
            xy = to_pixels(terrain.project([(point[1], point[0])]), bounds, mpp, SS)[0]
            marks.append((kind, xy))
    big = variant == "hero"
    for kind, (x, y) in marks:
        if kind == "trailhead":
            r = (11 if big else 7) * SS
            ring = (3.5 if big else 2.5) * SS
            draw.ellipse((x - r - ring, y - r - ring, x + r + ring, y + r + ring), fill=pal["casing"] + (255,))
            draw.ellipse((x - r, y - r, x + r, y + r), fill=pal["core"] + (255,))
            inner = r * 0.38
            draw.ellipse((x - inner, y - inner, x + inner, y + inner), fill=pal["casing"] + (255,))
        else:
            s = (15 if big else 9.5) * SS
            outline = (3.5 if big else 2.5) * SS
            tri = [(x, y - s), (x + s * 0.95, y + s * 0.62), (x - s * 0.95, y + s * 0.62)]
            grow = [(x, y - s - outline * 1.6), (x + (s + outline * 1.4) * 0.95, y + (s + outline) * 0.62 + outline * 0.4),
                    (x - (s + outline * 1.4) * 0.95, y + (s + outline) * 0.62 + outline * 0.4)]
            draw.polygon(grow, fill=pal["casing"] + (255,))
            draw.polygon(tri, fill=pal["peak"] + (255,))

    if big and font_dir:
        f = font(font_dir, "DMSans.ttf", 22 * SS, 600)
        taken = []  # label boxes already placed
        dense = dense_points(pts, 6 * SS)
        for kind, (x, y) in reversed(marks):  # trailhead first
            text = "Trailhead" if kind == "trailhead" else "High point"
            box = place_label(draw, f, text, (x, y), dense, taken, (W, H))
            if box:
                taken.append(box)
                label(draw, (box[0], (box[1] + box[3]) / 2), text, f, "lm", pal)

    out = image.convert("RGB").resize(size, Image.Resampling.LANCZOS)
    buffer = io.BytesIO()
    out.save(buffer, "WEBP", quality=WEBP_QUALITY, method=6)
    return buffer.getvalue()


# ---------------------------------------------------------------- networks

# Trail colours by OSM piste:difficulty (app/route_lines.NETWORK_DIFFICULTY);
# the same values are used by the interactive map (frontend lib/skiNetwork.ts).
DIFFICULTY_COLOURS = {"easy": (34, 139, 72), "intermediate": (30, 98, 200), "difficult": (22, 22, 22),
                      "unknown": (135, 135, 135)}
DIFFICULTY_LABELS = (("easy", "Easy"), ("intermediate", "Intermediate"), ("difficult", "Difficult"))
NETWORK_PALETTE = {
    "summer": {"casing": (254, 250, 224), "road": (150, 138, 112), "river": (122, 160, 196), "lit": (255, 200, 60),
               "panel": (254, 250, 224)},
    "winter": {"casing": (226, 233, 243), "road": (118, 134, 160), "river": (72, 112, 160), "lit": (255, 206, 84),
               "panel": (16, 30, 54)},
}
# Where the network may go (fractions of the image): inside both page crops
# (16:7 desktop, 3:2 phone), above the legend row and the name in the corner.
NETWORK_BOX = {"hero": (0.05, 0.19, 0.89, 0.72), "thumb": (0.07, 0.10, 0.93, 0.72)}


def network_view(points: np.ndarray, size: tuple[int, int], box) -> tuple[float, float, np.ndarray, np.ndarray]:
    """(rotation in radians, metres per pixel, rotated-centre offset, centre):
    the rotation (up to 90 degrees either way) that lets the network fill
    `box` most, with a slight preference for less rotation."""
    w, h = size
    bw, bh = (box[2] - box[0]) * w, (box[3] - box[1]) * h
    centre = points.mean(0)
    rel = points - centre
    best = None
    for deg in range(-90, 91, 2):
        phi = math.radians(deg)
        c, s = math.cos(phi), math.sin(phi)
        x = c * rel[:, 0] - s * rel[:, 1]
        y = s * rel[:, 0] + c * rel[:, 1]
        mpp = max((x.max() - x.min()) / bw, (y.max() - y.min()) / bh) * (1 + 0.0015 * abs(deg))
        if best is None or mpp < best[1]:
            best = (phi, mpp, np.array([(x.max() + x.min()) / 2, (y.max() + y.min()) / 2]))
    phi, mpp, mid = best
    mpp /= (1 + 0.0015 * abs(math.degrees(phi)))
    return phi, mpp, mid, centre


def render_network(trail: dict, terrain: Terrain, variant: str, font_dir: Path, style: str = "summer",
                   phone: bool = False) -> bytes:
    """A ski trail network on the topo style: trails coloured by difficulty,
    the main named trails a little thicker, lit trails glowing, the lodge,
    access roads, rivers and town for context, a north arrow (the view is
    turned to fit the network) and a legend. phone=True draws the medium
    (phone) copy: the hero's layout with only the lodge labelled, larger."""
    import contourpy

    pal, npal = PALETTES[style], NETWORK_PALETTE[style]
    size = HERO if variant == "hero" else THUMB
    big = variant == "hero"
    w, h = size
    W, H = w * SS, h * SS
    route, ctx = trail["route"], trail["route"].get("context") or {}
    feats = route["features"]
    proj = lambda pts: terrain.project([(p[1], p[0]) for p in pts])
    all_pts = np.vstack([proj(f["line"]) for f in feats])
    box = NETWORK_BOX[variant]
    phi, mpp, mid, centre = network_view(all_pts, size, box)
    c, s = math.cos(phi), math.sin(phi)
    k = mpp / SS
    box_cx, box_cy = (box[0] + box[2]) / 2 * W, (box[1] + box[3]) / 2 * H

    def to_px(xy: np.ndarray) -> list[tuple[float, float]]:
        rel = xy - centre
        x = c * rel[:, 0] - s * rel[:, 1] - mid[0]
        y = s * rel[:, 0] + c * rel[:, 1] - mid[1]
        return list(zip((box_cx + x / k).tolist(), (box_cy - y / k).tolist()))

    def to_metric(u: float, v: float) -> tuple[float, float]:
        x, y = (u - box_cx) * k + mid[0], -(v - box_cy) * k + mid[1]
        return centre[0] + c * x + s * y, centre[1] - s * x + c * y

    # Terrain: an axis-aligned grid around the turned frame, warped into it.
    corners = np.array([to_metric(u, v) for u, v in ((0, 0), (W, 0), (0, H), (W, H))])
    pad = 200
    west, south = corners.min(0) - pad
    east, north = corners.max(0) + pad
    cols = max(160, w // 3)
    rows = max(100, round(cols * (north - south) / (east - west)))
    z = terrain.grid((west, south, east, north), (rows, cols))
    cell_m = (east - west) / cols
    image = Image.new("RGBA", (W, H), pal["paper"] + (255,))

    def grid_xy(u, v):
        x, y = to_metric(u, v)
        return (x - west) / (east - west) * (cols - 1), (north - y) / (north - south) * (rows - 1)

    (g0x, g0y), (g1x, g1y), (g2x, g2y) = grid_xy(0, 0), grid_xy(1, 0), grid_xy(0, 1)
    affine = (g1x - g0x, g2x - g0x, g0x, g1y - g0y, g2y - g0y, g0y)
    if np.isfinite(z).any():
        shade = hillshade(smooth(z, 1), cell_m)
        dark = np.clip(0.78 - shade, 0, 1) * (0.20 if big else 0.24) * pal["shade_k"]
        alpha = Image.fromarray(np.nan_to_num(dark * 255).astype(np.uint8), "L")
        alpha = alpha.transform((W, H), Image.Transform.AFFINE, affine, resample=Image.Resampling.BICUBIC)
        alpha = alpha.filter(ImageFilter.GaussianBlur(SS * 1.5))
        layer = Image.new("RGBA", (W, H), pal["shade"] + (0,))
        layer.putalpha(alpha)
        image = Image.alpha_composite(image, layer)
        zs = smooth(z, 2 if mpp < 15 else 3)
        lo, hi = np.nanmin(zs), np.nanmax(zs)
        step = contour_interval(hi - lo)
        generator = contourpy.contour_generator(z=np.where(np.isnan(zs), lo - 1000, zs))
        lines = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        ld = ImageDraw.Draw(lines)
        minor_w, index_w = (1.3, 2.6) if big else (1.0, 2.0)
        for level in np.arange(max(math.ceil(lo / step) * step, step), hi, step):
            index = round(level / step) % 5 == 0
            colour = pal["contour"] + (round(255 * (pal["index_a"] if index else pal["minor_a"])),)
            for seg in generator.lines(level):
                if len(seg) < 3:
                    continue
                metric = np.column_stack([west + seg[:, 0] / (cols - 1) * (east - west),
                                          north - seg[:, 1] / (rows - 1) * (north - south)])
                ld.line(to_px(metric), fill=colour, width=round((index_w if index else minor_w) * SS), joint="curve")
        image = Image.alpha_composite(image, lines)

    draw = ImageDraw.Draw(image)
    scale = 1.0 if big else 0.72
    # Context under the trails: rivers, then roads.
    river_px, road_px = [], []
    for r in ctx.get("rivers") or []:
        pts = to_px(proj(r["line"]))
        polyline(draw, pts, npal["river"] + (255,), 7 * scale * SS)
        river_px.append((r["name"], pts))
    for r in ctx.get("roads") or []:
        pts = to_px(proj(r["line"]))
        major = r.get("highway") in ("motorway", "trunk", "primary", "secondary")
        polyline(draw, pts, npal["road"] + (255,), (4.2 if major else 3.2) * scale * SS)
        road_px.append((r, pts))

    # Trails: lit glow, then casings, then colours (thicker for the main named trails).
    feat_px = [(f, to_px(proj(f["line"]))) for f in feats]
    for f, pts in feat_px:
        if f["lit"]:
            polyline(draw, pts, npal["lit"] + (150,), (15 if f["major"] else 13) * scale * SS)
    for f, pts in feat_px:
        polyline(draw, pts, npal["casing"] + (255,), (7.4 if f["major"] else 5.4) * scale * SS)
    for f, pts in feat_px:
        polyline(draw, pts, DIFFICULTY_COLOURS[f["difficulty"]] + (255,), (4.6 if f["major"] else 3.0) * scale * SS)

    taken: list[tuple[float, float, float, float]] = []
    inside = lambda x, y: box[0] * W * 0.6 < x < W - (1 - box[2]) * W * 0.6 and 0.16 * H < y < 0.84 * H
    dense = np.array([p for _, pts in feat_px for p in pts[::2]]) if feat_px else np.zeros((0, 2))

    # The lodge (the trailhead is at its door).
    lodge = (ctx.get("lodge") or {}).get("at") or route.get("trailhead")
    lodge_label = (ctx.get("lodge") or {}).get("name") or "Trailhead"
    if lodge:
        x, y = to_px(proj([lodge]))[0]
        r = (11 if big else 7) * SS
        ring = (3.5 if big else 2.5) * SS
        draw.ellipse((x - r - ring, y - r - ring, x + r + ring, y + r + ring), fill=pal["casing"] + (255,))
        draw.ellipse((x - r, y - r, x + r, y + r), fill=pal["core"] + (255,))
        draw.ellipse((x - r * 0.38, y - r * 0.38, x + r * 0.38, y + r * 0.38), fill=pal["casing"] + (255,))
        taken.append((x - r - ring, y - r - ring, x + r + ring, y + r + ring))
    if big and font_dir:
        f_mark = font(font_dir, "DMSans.ttf", (46 if phone else 31) * SS, 700)
        f_trail = font(font_dir, "DMSans.ttf", 26 * SS, 600)
        f_place = font(font_dir, "DMSans.ttf", 28 * SS, 600)
        if lodge:
            spot = place_label(draw, f_mark, lodge_label, (x, y), dense, taken, (W, H))
            if spot:
                taken.append(spot)
                label(draw, (spot[0], (spot[1] + spot[3]) / 2), lodge_label, f_mark, "lm", pal)
            # Keep other labels well clear of the trailhead marker and its label.
            keep = (r + ring) * 4
            taken.append((x - keep, y - keep, x + keep, y + keep))
            if spot:
                pad = 18 * SS
                taken.append((spot[0] - pad, spot[1] - pad, spot[2] + pad, spot[3] + pad))

        def try_label(text, candidates, f, fill=None, anchors=("mm",)):
            for (px, py) in candidates:
                if not inside(px, py):
                    continue
                for anchor in anchors:
                    gap = {"mm": 0, "lm": 14 * SS, "rm": -14 * SS}[anchor]
                    l, t, rr, b = draw.textbbox((px + gap, py), text, font=f, anchor=anchor, stroke_width=f.size // 6)
                    bx = (l - 6 * SS, t - 4 * SS, rr + 6 * SS, b + 4 * SS)
                    if any(not (bx[2] < q[0] or bx[0] > q[2] or bx[3] < q[1] or bx[1] > q[3]) for q in taken):
                        continue
                    if bx[0] < 0.04 * W or bx[2] > 0.96 * W or bx[1] < 0.16 * H or bx[3] > 0.76 * H:
                        continue
                    taken.append(bx)
                    draw.text((px + gap, py), text, font=f, fill=(fill or pal["ink"]) + (255,), anchor=anchor,
                              stroke_width=max(2, f.size // 6), stroke_fill=pal["halo"] + (235,))
                    return True
            return False

        if not phone:
            # The access road next to the lodge, before trail names take the room.
            for r, pts in road_px:
                if r.get("name") and r.get("highway") not in ("motorway", "trunk", "primary", "secondary", "tertiary"):
                    near = [(x, y + dy) for dy in (0, -36 * SS, 36 * SS) for x, y in pts]
                    if try_label(r["name"], near, f_place, npal["road"], anchors=("rm", "mm", "lm")):
                        break
            # Main named trails: label at the middle of their longest piece, longest trails first.
            totals: dict[str, float] = {}
            longest: dict[str, list] = {}
            for f, pts in feat_px:
                if f["major"] and f["name"]:
                    length = sum(math.dist(a, b) for a, b in zip(pts, pts[1:]))
                    totals[f["name"]] = totals.get(f["name"], 0) + length
                    if length > (longest.get(f["name"]) or (0, None))[0]:
                        longest[f["name"]] = (length, pts)
            placed = 0
            for name in sorted(totals, key=totals.get, reverse=True):
                pts = longest[name][1]
                mid_i = len(pts) // 2
                offsets = [(0, -16 * SS), (0, 16 * SS), (22 * SS, 0), (-22 * SS, 0)]
                if try_label(name, [(pts[mid_i][0] + dx, pts[mid_i][1] + dy) for dx, dy in offsets], f_trail):
                    placed += 1
                if placed >= 5:
                    break
            # Context labels: the river, the main road, the town.
            for r, pts in road_px:
                if r.get("highway") in ("secondary", "primary") and r.get("name"):
                    text = r["name"].replace(" Road", " Rd") + (f" ({r['ref']})" if r.get("ref") else "")
                    if try_label(text, pts, f_place, npal["road"], anchors=("rm", "lm", "mm")):
                        break
            for name, pts in river_px:
                if try_label(name, pts[::max(1, len(pts) // 10)], f_place, npal["river"]):
                    break
            town = ctx.get("town")
            if town:
                tx, ty = to_px(proj([town["at"]]))[0]
                try_label(town["name"], [(tx, ty)], font(font_dir, "DMSans.ttf", 30 * SS, 700))

    # North arrow (the view may be turned) and the legend row, bottom right.
    a = proj([[lodge[0] if lodge else 0, lodge[1] if lodge else 0], [(lodge[0] if lodge else 0) + 0.01, lodge[1] if lodge else 0]])
    (p0x, p0y), (p1x, p1y) = to_px(a)
    ang = math.atan2(p1y - p0y, p1x - p0x)
    if big:
        ax, ay, L = 0.935 * W, 0.235 * H, 30 * SS
    else:
        ax, ay, L = 0.93 * W, 0.17 * H, 22 * SS
    tip = (ax + math.cos(ang) * L, ay + math.sin(ang) * L)
    tail = (ax - math.cos(ang) * L * 0.7, ay - math.sin(ang) * L * 0.7)
    side = (math.cos(ang + math.pi / 2) * L * 0.42, math.sin(ang + math.pi / 2) * L * 0.42)
    draw.ellipse((ax - L * 1.25, ay - L * 1.25, ax + L * 1.25, ay + L * 1.25), fill=npal["panel"] + (215,))
    draw.polygon([tip, (tail[0] + side[0], tail[1] + side[1]), (ax, ay), (tail[0] - side[0], tail[1] - side[1])],
                 fill=pal["ink"] + (255,))
    if big and font_dir:
        f_n = font(font_dir, "DMSans.ttf", 20 * SS, 700)
        # "N" sits beyond the arrow's tip.
        nx, ny = ax + math.cos(ang) * L * 1.55, ay + math.sin(ang) * L * 1.55
        draw.text((nx, ny), "N", font=f_n, fill=pal["ink"] + (255,), anchor="mm",
                  stroke_width=f_n.size // 6, stroke_fill=pal["halo"] + (235,))

    if big and font_dir and not phone:
        # No legend on the phone copy: the page's trail name covers that corner
        # there, and the interactive map (one tap) has the full legend.
        f_leg = font(font_dir, "DMSans.ttf", 28 * SS, 600)
        items = [(DIFFICULTY_COLOURS[key], text, False) for key, text in DIFFICULTY_LABELS
                 if any(f["difficulty"] == key for f in feats)]
        if any(f["difficulty"] == "unknown" for f in feats):
            items.append((DIFFICULTY_COLOURS["unknown"], "Not rated", False))
        if any(f["lit"] for f in feats):
            items.append((DIFFICULTY_COLOURS["intermediate"], "Lit at night", True))
        # Two columns, bottom right: compact enough to stay clear of the name.
        sw, row_h, pad = 38 * SS, 44 * SS, 16 * SS
        cols_n = 2
        col_w = [max(sw + 10 * SS + draw.textlength(t, font=f_leg) for _, t, _ in items[i::cols_n]) for i in range(cols_n)]
        rows_n = math.ceil(len(items) / cols_n)
        x1, y1 = 0.955 * W, 0.835 * H
        x0 = x1 - (sum(col_w) + 22 * SS + pad * 2)
        y0 = y1 - (rows_n * row_h + pad)
        draw.rounded_rectangle((x0, y0, x1, y1), radius=14 * SS, fill=npal["panel"] + (225,))
        for i, (colour, text, lit) in enumerate(items):
            col, row = i % cols_n, i // cols_n
            x = x0 + pad + (col_w[0] + 22 * SS if col else 0)
            y = y0 + pad / 2 + row_h * (row + 0.5)
            if lit:
                draw.line((x, y, x + sw, y), fill=npal["lit"] + (200,), width=round(13 * SS))
            draw.line((x, y, x + sw, y), fill=npal["casing"] + (255,), width=round(7.4 * SS))
            draw.line((x, y, x + sw, y), fill=colour + (255,), width=round(4.6 * SS))
            draw.text((x + sw + 10 * SS, y), text, font=f_leg, fill=pal["ink"] + (255,), anchor="lm")

    out = image.convert("RGB").resize(MEDIUM if phone else size, Image.Resampling.LANCZOS)
    buffer = io.BytesIO()
    out.save(buffer, "WEBP", quality=WEBP_QUALITY, method=6)
    return buffer.getvalue()


# ---------------------------------------------------------------- commands

def cmd_render(args) -> int:
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    trails = drawable_routes()
    if args.only:
        wanted = {tuple(o.split("|", 1)) for o in args.only}
        trails = [t for t in trails if (t["name"], t["province_code"]) in wanted]
    manifest_path = out / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.exists() else {}
    terrain = Terrain()
    font_dir = Path(args.font_dir) if args.font_dir else None
    winter = winter_listed()
    for i, trail in enumerate(trails, 1):
        digest = route_hash(trail["route"])
        entry = manifest.get(trail["key"])
        files = {v: out / f"{trail['key']}-{digest}-{v}.webp" for v in ("hero", "medium", "thumb")}
        # Winter-listed trails also get a winter-styled copy (navy, white route).
        is_winter = (trail["name"], trail["province_code"]) in winter
        winter_files = {v: out / f"{trail['key']}-{digest}-winter-{v}.webp" for v in ("hero", "medium", "thumb")} if is_winter else {}
        if (entry and entry["hash"] == digest and all(p.exists() for p in [*files.values(), *winter_files.values()])
                and not args.force):
            print(f"{i:>3}/{len(trails)} {trail['name']}: unchanged")
            continue
        for variant in ("hero", "thumb"):
            draw_fn = render_network if trail["route"].get("features") else render
            files[variant].write_bytes(draw_fn(trail, terrain, variant, font_dir))
            if is_winter:
                winter_files[variant].write_bytes(draw_fn(trail, terrain, variant, font_dir, style="winter"))
        if trail["route"].get("features"):
            # A network's phone copy is drawn, not downscaled: fewer, larger labels.
            files["medium"].write_bytes(render_network(trail, terrain, "hero", font_dir, phone=True))
            if is_winter:
                winter_files["medium"].write_bytes(render_network(trail, terrain, "hero", font_dir, style="winter",
                                                                  phone=True))
            hero_size = Image.open(files["hero"]).size
        else:
            hero_size = save_medium(files["hero"], files["medium"])
            if is_winter:
                save_medium(winter_files["hero"], winter_files["medium"])
        manifest[trail["key"]] = {
            "name": trail["name"], "province_code": trail["province_code"], "hash": digest,
            "hero": files["hero"].name, "medium": files["medium"].name, "thumb": files["thumb"].name,
            "hero_width": hero_size[0], "hero_height": hero_size[1],
            "bytes": {v: p.stat().st_size for v, p in files.items()},
            **({"winter": {v: p.name for v, p in winter_files.items()}} if is_winter else {}),
        }
        manifest_path.write_text(json.dumps(manifest, indent=1, ensure_ascii=False), encoding="utf-8")
        print(f"{i:>3}/{len(trails)} {trail['name']}: {manifest[trail['key']]['bytes']['hero'] // 1024} KB hero", flush=True)
    print(f"Rendered into {out}. Nothing was uploaded.")
    return 0


def plan_upload(db, manifest: dict, drawable: set[str] | None = None) -> dict:
    """What an upload would do, by trail: new, changed (redrawn) or unchanged,
    plus which matched trails show it now (no photo)."""
    from app.models.trail import Trail
    from app.models.trail_photo import TrailPhoto, TrailRouteMap

    from sqlalchemy import inspect

    from sqlalchemy.orm import noload

    trails = {(t.name, t.province_code): t
              for t in db.query(Trail).options(noload("*")).filter(Trail.retired_at.is_(None)).all()}
    # A dry run works before migration b9e4d2a7c1f6 (every map is then new); an upload doesn't.
    table_exists = inspect(db.get_bind()).has_table(TrailRouteMap.__tablename__)
    existing = {r.trail_id: r for r in db.query(TrailRouteMap).all()} if table_exists else {}
    with_photo = {r.trail_id for r in db.query(TrailPhoto.trail_id).all()}
    plan = {"new": [], "changed": [], "unchanged": [], "unmatched": [], "shown": [], "removed": [],
            "table_exists": table_exists}
    # Only maps of routes that pass validation now; a trail whose route
    # failed has its old map taken down.
    if drawable is None:
        drawable = {t["key"] for t in drawable_routes()}
    manifest = {k: v for k, v in manifest.items() if k in drawable}
    wanted = {(e["name"], e["province_code"]) for e in manifest.values()}
    by_id = {t.id: t for t in trails.values()}
    for trail_id, row in existing.items():
        trail = by_id.get(trail_id)
        if trail is None or (trail.name, trail.province_code) not in wanted:
            plan["removed"].append((trail, row))
    for key, entry in sorted(manifest.items()):
        trail = trails.get((entry["name"], entry["province_code"]))
        if trail is None:
            plan["unmatched"].append(entry["name"])
            continue
        row = existing.get(trail.id)
        state = "new" if row is None else "unchanged" if row.route_hash == entry["hash"] else "changed"
        plan[state].append((trail, entry, row))
        if trail.id not in with_photo:
            plan["shown"].append(entry["name"])
    return plan


def winter_paths(hero_path: str) -> dict[str, str]:
    """Storage paths of a map's winter-styled copy (app/schemas/trail.route_map_winter_path)."""
    base = hero_path[: -len("-hero.webp")]
    return {v: f"{base}-winter-{v}.webp" for v in ("hero", "medium", "thumb")}


def old_files(row) -> list[str]:
    # Maps from before style 2 have no medium, and most have no winter copy;
    # deleting a missing file is harmless.
    return [*winter_paths(row.hero_path).values(), row.hero_path, row.thumb_path,
            row.hero_path[: -len("-hero.webp")] + "-medium.webp"]


def upload_winter(storage, source: Path, entry: dict, hero_path: str) -> bool:
    """Upload an entry's winter copy next to hero_path; False when it has none."""
    files = entry.get("winter")
    if not files or not all((source / name).exists() for name in files.values()):
        return False
    for variant, path in winter_paths(hero_path).items():
        storage.upload(path, (source / files[variant]).read_bytes(), upsert=True)
    return True


def cmd_upload(args) -> int:
    from app.database import SessionLocal, engine
    from app.models.trail_photo import TrailRouteMap
    from app.trail_photos import StorageError, storage_from_env

    source = Path(args.dir)
    manifest = json.loads((source / "manifest.json").read_text(encoding="utf-8"))
    host = engine.url.host or ""
    local = host in LOCAL_HOSTS
    print(f"Target database host: {host} ({'local' if local else 'NOT local'})")
    if not args.dry_run and not local and args.confirm_host != host:
        sys.exit(f"Refusing to write to {host}: pass --confirm-host {host} to confirm.")
    storage = None if args.dry_run else storage_from_env()
    if not args.dry_run and storage is None:
        sys.exit("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are needed to upload.")

    db = SessionLocal()
    try:
        if args.winter_only:
            return winter_only_upload(db, storage, source, manifest, args.dry_run)
        plan = plan_upload(db, manifest)
        print(f"Route maps in {source}: {len(manifest)}")
        print(f"New: {len(plan['new'])}, redrawn: {len(plan['changed'])}, unchanged: {len(plan['unchanged'])}, "
              f"unmatched: {len(plan['unmatched'])}, taken down: {len(plan['removed'])}")
        for trail, _ in plan["removed"]:
            print(f"  take down: {trail.name if trail else '(retired trail)'}")
        for name in plan["unmatched"]:
            print(f"  unmatched: {name}")
        if not plan["table_exists"]:
            print("trail_route_maps doesn't exist yet: run migration b9e4d2a7c1f6 before uploading.")
        print(f"Shown now (trail has no photo): {len(plan['shown'])}")
        for name in plan["shown"]:
            print(f"  - {name}")
        if args.dry_run:
            print("Dry run: nothing uploaded or written.")
            return 0
        if not plan["table_exists"]:
            sys.exit("Run migration b9e4d2a7c1f6 first; nothing uploaded.")
        stale = []
        for trail, entry, row in plan["new"] + plan["changed"]:
            hero_path = f"{trail.id}/route-map-{entry['hash']}-hero.webp"
            thumb_path = f"{trail.id}/route-map-{entry['hash']}-thumb.webp"
            medium_path = f"{trail.id}/route-map-{entry['hash']}-medium.webp"
            try:
                storage.upload(hero_path, (source / entry["hero"]).read_bytes(), upsert=True)
                storage.upload(medium_path, (source / entry["medium"]).read_bytes(), upsert=True)
                storage.upload(thumb_path, (source / entry["thumb"]).read_bytes(), upsert=True)
                has_winter = upload_winter(storage, source, entry, hero_path)
            except StorageError as error:
                db.rollback()
                sys.exit(f"Upload failed for {entry['name']}: {error}. Database unchanged; rerun to retry.")
            if row is not None:
                stale += old_files(row)
            db.merge(TrailRouteMap(trail_id=trail.id, hero_path=hero_path, thumb_path=thumb_path,
                                   hero_width=entry["hero_width"], hero_height=entry["hero_height"],
                                   route_hash=entry["hash"], has_winter=has_winter))
            print(f"  uploaded {entry['name']}", flush=True)
        for trail, row in plan["removed"]:
            stale += old_files(row)
            db.delete(row)
            print(f"  took down {trail.name if trail else row.trail_id}", flush=True)
        db.commit()
        if stale:
            try:
                storage.delete(stale)
            except StorageError as error:
                print(f"Couldn't delete {len(stale)} replaced files ({error}); they're unreferenced.")
        print(f"Wrote {len(plan['new']) + len(plan['changed'])} route maps; took down {len(plan['removed'])}.")
        return 0
    finally:
        db.close()


def winter_only_upload(db, storage, source: Path, manifest: dict, dry_run: bool) -> int:
    """Add winter copies to maps already in the database, and nothing else:
    only trails whose stored map has the same route hash as the manifest; no
    map is drawn anew, redrawn or taken down (so a partial render is safe)."""
    from app.models.trail import Trail
    from app.models.trail_photo import TrailRouteMap
    from app.trail_photos import StorageError
    from sqlalchemy.orm import noload

    trails = {(t.name, t.province_code): t
              for t in db.query(Trail).options(noload("*")).filter(Trail.retired_at.is_(None)).all()}
    rows = {r.trail_id: r for r in db.query(TrailRouteMap).all()}
    todo, skipped = [], []
    for entry in manifest.values():
        if not entry.get("winter"):
            continue
        trail = trails.get((entry["name"], entry["province_code"]))
        row = rows.get(trail.id) if trail else None
        if row is None or row.route_hash != entry["hash"]:
            skipped.append(f"{entry['name']} ({'no stored map' if row is None else 'stored map differs: run a full upload'})")
            continue
        todo.append((entry, row))
    print(f"Winter copies to upload: {len(todo)}; skipped: {len(skipped)}")
    for name in skipped:
        print(f"  skip: {name}")
    for entry, row in todo:
        print(f"  - {entry['name']}{' (replacing)' if row.has_winter else ''}")
    if dry_run:
        print("Dry run: nothing uploaded or written.")
        return 0
    for entry, row in todo:
        try:
            upload_winter(storage, source, entry, row.hero_path)
        except StorageError as error:
            db.rollback()
            sys.exit(f"Upload failed for {entry['name']}: {error}. Database unchanged; rerun to retry.")
        row.has_winter = True
    db.commit()
    print(f"Marked {len(todo)} maps as having a winter copy.")
    return 0


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="command", required=True)
    r = sub.add_parser("render", help="draw route maps into a folder")
    r.add_argument("--out", required=True)
    r.add_argument("--font-dir", help="folder with Fraunces-Italic.ttf and DMSans.ttf (marker labels)")
    r.add_argument("--only", nargs="*", help='"Trail name|AB" ...')
    r.add_argument("--force", action="store_true", help="redraw unchanged routes too")
    u = sub.add_parser("upload", help="upload rendered maps and write trail_route_maps")
    u.add_argument("dir")
    u.add_argument("--dry-run", action="store_true")
    u.add_argument("--confirm-host")
    u.add_argument("--winter-only", action="store_true",
                   help="only add winter copies to maps already stored with the same route (nothing else changes)")
    args = parser.parse_args(argv)
    return cmd_render(args) if args.command == "render" else cmd_upload(args)


if __name__ == "__main__":
    sys.exit(main())
