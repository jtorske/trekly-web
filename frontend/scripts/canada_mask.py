"""Build public/geo/outside-canada.json: the veil Explore's map draws outside Canada.

Source: Natural Earth 1:10m Admin 0 - Countries (public domain), e.g.
https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_admin_0_countries.geojson

What stays clear (not veiled):
  * Canada's land, every island included;
  * Canada's own waters: the bays, gulfs and channels its coasts close in
    (Hudson Bay, James Bay, the Gulf of St. Lawrence, the Arctic channels),
    found by a morphological closing: grow Canada by CLOSE_KM, fill the
    holes that leaves, shrink it back;
  * a COAST_KM band of sea along every coast, so the veil starts offshore
    and not on the beach;
  * its half of the Great Lakes (Natural Earth's countries layer runs the
    border down the middle of each lake).
Everything else (other countries' land and the open ocean) is veiled.

The geometry is worked in a Lambert azimuthal equal-area projection centred
on Canada, so kilometres mean kilometres from the 49th parallel to Ellesmere,
then simplified to SIMPLIFY_M and written as one (Multi)Polygon in lng/lat
with RFC 7946 winding (outer rings counter-clockwise, holes clockwise), which
MapLibre needs to tell holes from outer rings.

Usage (needs shapely and pyproj):
  python scripts/canada_mask.py path/to/ne_10m_admin_0_countries.geojson
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pyproj
import shapely
from shapely import make_valid
from shapely.geometry import MultiPolygon, Polygon, box, mapping, shape
from shapely.geometry.polygon import orient
from shapely.ops import unary_union

CLOSE_KM = 80
COAST_KM = 20
SIMPLIFY_M = 1000
DECIMALS = 4
# Web Mercator stops here.
MAX_LAT = 85.0511
# Foreign land near enough to matter (the rest of the world is veiled anyway).
REGION = box(-179.9, 30, -10, 84)

OUT = Path(__file__).resolve().parent.parent / "public" / "geo" / "outside-canada.json"


def polygons(geom):
    if geom.is_empty:
        return []
    if isinstance(geom, Polygon):
        return [geom]
    if isinstance(geom, MultiPolygon):
        return list(geom.geoms)
    return [g for part in getattr(geom, "geoms", []) for g in polygons(part)]


def fill_holes(geom):
    return unary_union([Polygon(p.exterior) for p in polygons(geom)])


def main(src: str) -> None:
    features = json.loads(Path(src).read_text(encoding="utf-8"))["features"]
    canada = []
    foreign = []
    for f in features:
        geom = make_valid(shape(f["geometry"]))
        if f["properties"]["ADM0_A3"] == "CAN":
            canada.append(geom)
        elif geom.intersects(REGION):
            foreign.append(geom.intersection(REGION))

    laea = pyproj.CRS.from_proj4("+proj=laea +lat_0=60 +lon_0=-96 +datum=WGS84 +units=m")
    to_laea = pyproj.Transformer.from_crs("EPSG:4326", laea, always_xy=True)
    to_lnglat = pyproj.Transformer.from_crs(laea, "EPSG:4326", always_xy=True)

    def project(transformer, geom):
        return shapely.transform(geom, lambda xy: np.column_stack(transformer.transform(xy[:, 0], xy[:, 1])))


    land = project(to_laea, unary_union(canada))
    others = project(to_laea, unary_union(foreign))
    island_count = len(polygons(land))

    # Canada's waters: close the bays and channels its coasts wrap around.
    closed = fill_holes(land.buffer(CLOSE_KM * 1000, 16)).buffer(-(CLOSE_KM - COAST_KM) * 1000, 16)
    # Every island keeps its own coastal band, even far offshore (Sable Island).
    clear = unary_union([closed, land.buffer(COAST_KM * 1000, 8)])
    # Never over another country's land (or its half of a border lake).
    clear = clear.difference(others)
    # Drop slivers the subtraction leaves (bits of strait between two shores).
    clear = unary_union([p for p in polygons(clear) if p.area > 1e6])
    clear = clear.simplify(SIMPLIFY_M, preserve_topology=True)
    clear = make_valid(project(to_lnglat, clear.segmentize(20_000)))

    world = box(-180, -MAX_LAT, 180, MAX_LAT)
    mask = make_valid(world.difference(clear))

    def rounded(p: Polygon) -> Polygon:
        r = lambda ring: [(round(x, DECIMALS), round(y, DECIMALS)) for x, y in ring.coords]
        return Polygon(r(p.exterior), [r(i) for i in p.interiors])

    parts = [orient(rounded(p), sign=1.0) for p in polygons(mask)]
    out = MultiPolygon(parts) if len(parts) > 1 else parts[0]
    assert out.is_valid, "the mask must be a valid polygon after rounding"

    doc = {
        "type": "Feature",
        "properties": {
            "source": "Natural Earth 1:10m Admin 0 - Countries (public domain)",
            "built_by": "frontend/scripts/canada_mask.py",
            "clear": f"Canada's land, its waters closed in by {CLOSE_KM} km, and a {COAST_KM} km coastal band; "
            f"simplified to {SIMPLIFY_M} m",
        },
        "geometry": mapping(out),
    }
    OUT.write_text(json.dumps(doc, separators=(",", ":")), encoding="utf-8")
    holes = sum(len(p.interiors) for p in parts)
    print(f"Canada polygons in the source: {island_count}")
    print(f"mask: {len(parts)} polygon(s), {holes} clear area(s), {OUT.stat().st_size / 1024:.0f} KB -> {OUT}")


if __name__ == "__main__":
    main(sys.argv[1])
