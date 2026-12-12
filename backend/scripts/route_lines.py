"""Validated route lines for every trail: trailhead points, a line from the
best source that passes validation, an elevation profile, and the reports
to review before anything is written.

Sources, tried in order; the first line that passes app/route_lines.py's
rules wins:
  a. an OpenStreetMap hiking route relation named for the trail;
  b. official open data (Parks Canada Trails APCA, DataBC Recreation Line,
     Alberta Designated and Provincial Trails, Ontario Trail Network as a
     fallback), each under its Open Government Licence;
  c. routing over the OpenStreetMap path network from the trailhead through
     the route spec's waypoints to its destination.
A trail whose candidates all fail gets no route map.

Run from backend/ (nothing touches catalog_data or a database until apply):

    # OSM slices: scripts/trail_routes.py extract (Geofabrik extracts)
    python scripts/route_lines.py fetch-official --pc <dir with Parks Canada geojson> --out <official dir>
    python scripts/route_lines.py build --osm <slices> --official <official dir> --out lines.json
    python scripts/route_lines.py report lines.json --out <report dir>
    python scripts/route_lines.py apply lines.json          # writes catalog_data/trail_routes.json

apply replaces only each trail's `route` and adds `trailhead_point`; the four
trail measures (distance, route type, gain, high point) are left as they are.
"""

import argparse
import csv
import json
import math
import sys
import time
from datetime import date
from pathlib import Path

import requests

BACKEND = Path(__file__).resolve().parents[1]
sys.path.append(str(BACKEND))
sys.path.append(str(BACKEND / "scripts"))

from app import route_geometry as g  # noqa: E402
from app import route_lines as rl  # noqa: E402
import trail_routes as tr  # noqa: E402

CATALOGUE = BACKEND / "catalog_data" / "trails_canada.json"
SPECS = BACKEND / "catalog_data" / "trail_route_specs.json"
ROUTES = BACKEND / "catalog_data" / "trail_routes.json"
UA = {"User-Agent": "trekly-route-pipeline/1.0"}

BC_WFS = "https://openmaps.gov.bc.ca/geo/pub/wfs"
BC_LAYER = "pub:WHSE_FOREST_TENURE.FTEN_RECREATION_LINES_SVW"
ON_QUERY = "https://ws.lioservices.lrc.gov.on.ca/arcgis2/rest/services/LIO_OPEN_DATA/LIO_Open04/MapServer/19/query"
AB_QUERY = ("https://geospatial.alberta.ca/mimas/rest/services/recreation/"
            "alberta_designated_and_provincial_trails/FeatureServer/1/query")


def _float(value):
    try:
        return float(value) if value not in (None, "", "None") else None
    except (TypeError, ValueError):
        return None


def bbox(lat, lon, radius_km):
    dlat = radius_km / 111.0
    dlon = radius_km / (111.0 * math.cos(math.radians(lat)))
    return lat - dlat, lon - dlon, lat + dlat, lon + dlon  # s, w, n, e


def catalogue():
    trails = json.loads(CATALOGUE.read_text(encoding="utf-8"))["trails"]
    return {tr.slug(t["name"], t["province_code"]): t for t in trails}


# ---------------------------------------------------------------- official data

def _lines(geometry):
    if not geometry:
        return []
    if geometry["type"] == "LineString":
        parts = [geometry["coordinates"]]
    elif geometry["type"] == "MultiLineString":
        parts = geometry["coordinates"]
    else:
        return []
    return [[(round(c[1], 6), round(c[0], 6)) for c in part] for part in parts if len(part) >= 2]


def normalise(source, feature):
    p = feature.get("properties") or {}
    if source == "parks_canada":
        names = [p.get("Name_Official_e"), p.get("Nom_Officiel_f"), p.get("Noms_Alt_Names"),
                 p.get("Trail_system_reseau_de_sentiers")]
        ref = p.get("OBJECTID")
    elif source == "databc":
        names = [p.get("PROJECT_NAME"), p.get("RECREATION_FEATURE_CODE") and None]
        ref = p.get("FOREST_FILE_ID")
    elif source == "ontario":
        names = [p.get("TRAIL_NAME"), p.get("TRAIL_ASSOCIATION")]
        ref = p.get("OGF_ID")
    else:
        names = [p.get("TRAIL_NAME") or p.get("trail_name") or p.get("NAME") or p.get("name")]
        ref = p.get("OBJECTID")
    names = [n.strip() for n in names if isinstance(n, str) and n.strip()]
    return [{"names": names, "coords": part, "ref": ref} for part in _lines(feature.get("geometry"))]


def cmd_fetch_official(args):
    """Parks Canada comes from the full layer download (--pc); DataBC,
    Ontario and Alberta are fetched per trail by bounding box."""
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    features = []
    for path in sorted(Path(args.pc).glob("pc_*.geojson")):
        features += json.loads(path.read_text(encoding="utf-8"))["features"]
    pc = [x for f in features for x in normalise("parks_canada", f)]
    (out / "parks_canada.json").write_text(json.dumps(pc, ensure_ascii=False), encoding="utf-8")
    print(f"Parks Canada: {len(pc)} line parts")
    cat = catalogue()
    for key, t in cat.items():
        lat, lon = float(t["latitude"]), float(t["longitude"])
        s, w, n, e = bbox(lat, lon, tr.search_radius_km(int(t.get("typical_duration_nights") or 0)))
        prov = t["province_code"]
        jobs = []
        if prov == "BC":
            jobs.append(("databc", BC_WFS, {"service": "WFS", "version": "2.0.0", "request": "GetFeature",
                                             "typeName": BC_LAYER, "outputFormat": "json", "srsName": "EPSG:4326",
                                             "bbox": f"{w},{s},{e},{n},EPSG:4326"}))
        if prov == "ON":
            jobs.append(("ontario", ON_QUERY, _arcgis(s, w, n, e)))
        if prov == "AB":
            jobs.append(("alberta", AB_QUERY, _arcgis(s, w, n, e)))
        for source, url, params in jobs:
            target = out / source / f"{key}.json"
            if target.exists() and not args.refresh:
                continue
            target.parent.mkdir(exist_ok=True)
            for attempt in range(3):
                try:
                    r = requests.get(url, params=params, headers=UA, timeout=120)
                    r.raise_for_status()
                    data = r.json()
                    if "error" in data:
                        raise RuntimeError(data["error"])
                    break
                except Exception as error:  # noqa: BLE001 - retried, then reported
                    if attempt == 2:
                        print(f"  {source} {key}: failed ({error})")
                        data = None
                    time.sleep(3)
            if data is None:
                continue
            parts = [x for f in data.get("features", []) for x in normalise(source, f)]
            target.write_text(json.dumps(parts, ensure_ascii=False), encoding="utf-8")
            print(f"  {source} {key}: {len(parts)} line parts", flush=True)


def _arcgis(s, w, n, e):
    return {"geometry": f"{w},{s},{e},{n}", "geometryType": "esriGeometryEnvelope", "inSR": "4326",
            "spatialRel": "esriSpatialRelIntersects", "outSR": "4326", "outFields": "*", "f": "geojson"}


def dedupe_parts(parts):
    """Parks Canada's layer repeats the same segment under several feature ids
    (3394 parts, 1621 distinct lines), which made named segments overshoot
    and fail to chain. Keep the first of each line, in either direction."""
    seen, out = set(), []
    for p in parts:
        pts = tuple((round(c[0], 6), round(c[1], 6)) for c in p["coords"])
        key = min(pts, pts[::-1])
        if key not in seen:
            seen.add(key)
            out.append(p)
    return out


def official_parts(official_dir, source, key, box, pc_cache={}):
    if source == "parks_canada":
        if "all" not in pc_cache:
            parts = json.loads((Path(official_dir) / "parks_canada.json").read_text(encoding="utf-8"))
            pc_cache["all"] = dedupe_parts(parts)
        s, w, n, e = box
        return [p for p in pc_cache["all"] if any(s <= c[0] <= n and w <= c[1] <= e for c in p["coords"][::5] + [p["coords"][-1]])]
    path = Path(official_dir) / source / f"{key}.json"
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else []


# ---------------------------------------------------------------- candidates

def rotate_loop(line, th):
    """A closed line restarted at its point nearest the trailhead."""
    if len(line) < 3 or g.haversine_m(line[0], line[-1]) > g.LOOP_CLOSE_M:
        return line
    i = min(range(len(line) - 1), key=lambda k: g.haversine_m(line[k], th))
    return line[i:-1] + line[:i + 1]


def shape(line, route_type, th, dest):
    """Orient and trim a whole named line to start at the trailhead."""
    if route_type == "loop":
        return rotate_loop(line, th)
    if dest is not None:
        return tr.cut(line, th, dest)
    i = min(range(len(line)), key=lambda k: g.haversine_m(line[k], th))
    # Start from the trailhead and run to whichever end is further away.
    before, after = line[:i + 1][::-1], line[i:]
    return after if g.path_length_m(after) >= g.path_length_m(before) else before


def relation_candidates(data, spec, names, route_type, th, dest):
    ids = [str(r) for r in spec.get("relation", [])]
    for rid, rel in (data or {}).get("relations", {}).items():
        if rid not in ids and rl.name_matches(rel["tags"].get("name"), names):
            ids.append(rid)
    for rid in ids:
        rel = data["relations"].get(rid)
        if rel is None:
            continue
        line, note = tr.relation_line(data, [rid], th)
        if line is None:
            continue
        if note and "gap" in note:
            yield None, {"source": "osm_relation", "ref": f"relation/{rid}", "name": rel["tags"].get("name"),
                         "reasons": [note.replace("largest", "relation has a")]}
            continue
        yield shape(line, route_type, th, dest), {"source": "osm_relation", "ref": f"relation/{rid}",
                                                  "name": rel["tags"].get("name")}


def official_candidates(parts, source, names, route_type, th, waypoints):
    """(1) the segments named for the trail, chained; (2) the trailhead
    routed through the spec's waypoints over the official network only."""
    named = [p for p in parts if any(rl.name_matches(n, names) for n in p["names"])]
    meta = {"source": source}
    if named:
        line, gap = g.chain([p["coords"] for p in named], near=th)
        label = sorted({p["names"][0] for p in named})
        if line and gap is not None and gap <= 50:
            yield shape(line, route_type, th, waypoints[-1] if len(waypoints) > 1 and route_type != "loop" else None), \
                {**meta, "name": ", ".join(label)[:120], "method": "named segments", "refs": sorted({str(p["ref"]) for p in named})[:40]}
        elif line:
            yield None, {**meta, "name": ", ".join(label)[:120], "method": "named segments",
                         "reasons": [f"named segments don't join (gap {gap:.0f} m)"]}
    if parts and len(waypoints) > 1:
        graph = g.Graph()
        for p in parts:
            preferred = any(rl.name_matches(n, names) for n in p["names"])
            graph.add_way(p["coords"], 0.5 if preferred else 1.0, (p["names"] or [None])[0])
        points, notes = g.route_through(graph, waypoints, snap_limit_m=150)
        if points:
            along = [n for n, _ in g.names_along(graph, points)]
            yield points, {**meta, "name": " > ".join(dict.fromkeys(a for a in along if a))[:160],
                           "method": "routed over official segments"}
        else:
            yield None, {**meta, "method": "routed over official segments", "reasons": notes[-1:] or ["no route"]}


def routing_candidate(data, spec, waypoints):
    if not data or len(waypoints) < 2:
        return None, {"source": "osm_routing", "reasons": ["no OSM slice" if not data else "no destination point"]}
    routed = {"method": "waypoints", "waypoints": [list(w) for w in waypoints],
              "prefer_names": list(spec.get("prefer_names", [])) + list(spec.get("names", [])),
              "prefer_relations": list(spec.get("prefer_relations", [])) + list(spec.get("relation", [])),
              "prefer_ways": spec.get("prefer_ways", []), "snap_limit_m": spec.get("snap_limit_m", 400)}
    if spec.get("within_relations"):
        routed["within_relations"] = spec["within_relations"]
    points, notes = tr.geometry_for(routed, data)
    meta = {"source": "osm_routing", "name": " > ".join(dict.fromkeys(n for n, _ in routed.get("_along") or []))[:160],
            "osm_ways": (routed.get("_ways") or [])[:400]}
    if not points:
        return None, {**meta, "reasons": notes[-1:] or ["no route"]}
    return points, meta


def named_spec_candidate(data, spec, th, route_type):
    """The Phase 1 named-ways line (method "named"), joined to the trailhead
    over mapped paths when it starts elsewhere."""
    if not data or spec.get("method") != "named":
        return None, None
    own = {**spec, "_point": spec.get("near") or spec.get("from") or th}
    points, notes = tr.geometry_for(own, data)
    meta = {"source": "osm_routing", "method": "named OSM ways", "name": ", ".join(spec.get("names", []))[:120],
            "osm_ways": (own.get("_ways") or [])[:400]}
    if not points:
        return None, {**meta, "reasons": notes[-1:] or ["no route"]}
    if route_type == "loop":
        points = rotate_loop(points, th)
    elif g.haversine_m(points[-1], th) < g.haversine_m(points[0], th):
        points = points[::-1]
    if g.haversine_m(points[0], th) > 50:
        graph = tr.graph_for(data)
        link, link_notes = g.route_through(graph, [th, points[0]], snap_limit_m=150)
        if not link:
            return None, {**meta, "reasons": ["named trail doesn't connect to the trailhead: " + "; ".join(link_notes[-1:])]}
        if g.path_length_m(link) > 3000:
            return None, {**meta, "reasons": [f"named trail starts {g.path_length_m(link):.0f} m along paths from the trailhead"]}
        if route_type == "loop":
            return None, {**meta, "reasons": ["named loop doesn't pass the trailhead"]}
        points = link + points[1:]
    return points, meta


# ---------------------------------------------------------------- build

def plan_for(key, trail, spec, entry):
    """Anchor (start the spec was built from), waypoints after it, route type."""
    route = (entry or {}).get("route") or {}
    old = route.get("line") or rl.line_of(route.get("geojson"))
    route_type = (entry or {}).get("route_type") or trail.get("route_type") or spec.get("line")
    if route_type in (None, "None"):
        route_type = spec.get("line") or "out_and_back"
    catalogue_pt = (float(trail["latitude"]), float(trail["longitude"]))
    if spec.get("waypoints"):
        anchor = tuple(spec["waypoints"][0])
        rest = [tuple(w) for w in spec["waypoints"][1:]]
    elif spec.get("from"):
        anchor, rest = tuple(spec["from"]), [tuple(spec["to"])] if spec.get("to") else []
    elif old:
        anchor, rest = tuple(old[0]), []
    else:
        anchor, rest = catalogue_pt, []
    if not rest and old:
        if route_type == "loop":
            far = max(old, key=lambda p: g.haversine_m(tuple(p), tuple(old[0])))
            rest = [tuple(far)]
        else:
            rest = [tuple(old[-1])]
    if route_type == "loop":
        if rest and g.haversine_m(rest[-1], anchor) <= rl.TRAILHEAD_MAX_M:
            rest = rest[:-1]
    return anchor, rest, route_type, catalogue_pt


def cmd_build(args):
    specs = json.loads(SPECS.read_text(encoding="utf-8"))
    routes = json.loads(ROUTES.read_text(encoding="utf-8"))["trails"]
    cat = catalogue()
    only = set(args.only or [])
    dem = None if args.no_dem else tr.Dem()
    access = json.loads(Path(args.access).read_text(encoding="utf-8")) if args.access else {}
    out = []
    for key, trail in cat.items():
        if only and key not in only and trail["rank"] not in only:
            continue
        spec = specs.get(key, {})
        entry = routes.get(key)
        anchor, rest, route_type, catalogue_pt = plan_for(key, trail, spec, entry)
        nights = int(trail.get("typical_duration_nights") or 0)
        data = tr.load_slice(args.osm, key)
        names = [trail["name"], *spec.get("prefer_names", []), *spec.get("names", [])]
        role = ((trail.get("verification") or {}).get("coordinates") or {}).get("role")
        if spec.get("trailhead"):
            th = rl.fixed_trailhead(spec["trailhead"])
        else:
            th = rl.pick_trailhead(anchor, (data or {}).get("features", []), names, catalogue_pt, role == "start")
        th_pt = (th["lat"], th["lon"])
        th["from_catalogue_m"] = round(g.haversine_m(th_pt, catalogue_pt))
        weak_reason = None
        if th["weak"]:
            near = access.get(key)
            th["access"] = near
            if near is None:
                weak_reason = "hand-picked start not checked for road or car-park access (run access)"
            elif not near["near"]:
                weak_reason = rl.WEAK_TRAILHEAD_REASON
        waypoints = [th_pt, *rest] + ([th_pt] if route_type == "loop" and rest else [])
        published = ((spec.get("published") or {}).get("distance_km") or {})
        published_km = published.get("value")
        dest = rest[-1] if rest and route_type != "loop" else None
        box = bbox(*catalogue_pt, tr.search_radius_km(nights))

        candidates = list(relation_candidates(data, spec, names, route_type, th_pt, dest))
        for source in rl.OFFICIAL:
            candidates += list(official_candidates(official_parts(args.official, source, key, box), source,
                                                   names, route_type, th_pt, waypoints))
        candidates.append(routing_candidate(data, spec, waypoints))
        named = named_spec_candidate(data, spec, th_pt, route_type)
        if named[1] is not None:
            candidates.append(named)
        page_km = _float((entry or {}).get("distance_km")) or _float(trail.get("distance_km"))

        attempts, chosen, pending = [], None, None
        for points, meta in candidates:
            if points is None or len(points) < 2:
                attempts.append({**meta, "passed": False, "reasons": meta.get("reasons") or ["no line"]})
                continue
            check = rl.check_line(points, route_type, th_pt, published_km, meta["source"], page_km=page_km)
            if weak_reason:
                check["reasons"].append(weak_reason)
                check["passed"] = check["distance_verified"] = False
            attempts.append({**{k: v for k, v in meta.items() if k != "osm_ways"}, **check})
            if pending is None and check["reasons"] == [rl.NEEDS_DISTANCE_REASON]:
                pending = (points, meta, check)
            if check["passed"] and chosen is None:
                chosen = (points, meta, check)
                if not args.all_attempts:
                    break
        result = {"key": key, "rank": int(trail["rank"]), "name": trail["name"], "province_code": trail["province_code"],
                  "route_type": route_type, "published_km": published_km, "published_url": published.get("url"),
                  "trailhead": th, "attempts": attempts, "had_line": bool(((entry or {}).get("route") or {}).get("line")),
                  "old_source": spec.get("method")}
        if not chosen and pending and result["had_line"]:
            # Only an official distance is missing: the current map stays up
            # (with this line, which passes the trailhead and loop checks) until
            # one is found. Trails without a map don't get one this way.
            chosen = pending
        if chosen:
            points, meta, check = chosen
            result.update(status="pass" if chosen is not pending else "keep_pending",
                          source=meta["source"], source_name=meta.get("name"),
                          source_ref=meta.get("ref") or meta.get("refs"), osm_ways=meta.get("osm_ways"),
                          hiked_km=check["hiked_km"], distance_verified=check["distance_verified"],
                          geojson=rl.to_geojson(points))
            if dem:
                profile = g.profile_for(points, route_type, dem.sample)
                if profile:
                    samples = g.resample(points)
                    hp = samples[profile.high_index]
                    result.update(profile=g.chart_points(profile), profile_gain_m=profile.gain_m,
                                  high_point=[round(hp[0], 6), round(hp[1], 6), profile.high_m],
                                  trailhead_m=profile.trailhead_m)
                    pub_gain = ((spec.get("published") or {}).get("elevation_gain_m") or {})
                    if pub_gain.get("value"):
                        compare = profile.gain_m
                        if route_type == "out_and_back" and pub_gain.get("one_way"):
                            out_m = round(g.ascent_m(profile.elevations_m))
                            compare = max(out_m, profile.gain_m - out_m)
                        result["published_gain_m"] = pub_gain["value"]
                        result["gain_compared_m"] = compare
                        result["gain_flag"] = rl.gain_flag(compare, pub_gain["value"])
                else:
                    result["profile_note"] = "MRDEM samples missing along the route"
        else:
            result["status"] = "fail"
        result["category"] = rl.category(result["status"], attempts)
        print(f"#{result['rank']:>3} {trail['name'][:34]:34} {result['status']:4} {result.get('source', ''):13}"
              f" {result.get('hiked_km', '')!s:>6} km  th: {th['source'][:28]} ({th['from_catalogue_m']} m)"
              + ("" if chosen else "  | " + "; ".join(r for a in attempts for r in a.get("reasons", [])[:1])[:200]),
              flush=True)
        out.append(result)
    Path(args.out).write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")


# ---------------------------------------------------------------- access

DRIVABLE = {"motorway", "trunk", "primary", "secondary", "tertiary", "unclassified", "residential", "service",
            "living_street", "motorway_link", "trunk_link", "primary_link", "secondary_link", "tertiary_link"}


def cmd_access(args):
    """For each hand-picked (weak) trailhead in a lines file: the nearest car
    park (any amenity=parking), trailhead node or drivable road within 300 m,
    from the Geofabrik extracts. Tracks don't count as drivable."""
    import osmium

    lines = json.loads(Path(args.lines).read_text(encoding="utf-8"))
    points = {r["key"]: (r["trailhead"]["lat"], r["trailhead"]["lon"]) for r in lines if r["trailhead"]["weak"]}
    grid = {}
    for key, (lat, lon) in points.items():
        for i in (math.floor(lat * 100) - 1, math.floor(lat * 100), math.floor(lat * 100) + 1):
            for j in range(math.floor(lon * 100) - 2, math.floor(lon * 100) + 3):
                grid.setdefault((i, j), []).append(key)
    best = {key: {"near": False, "what": None, "dist_m": None, "ref": None} for key in points}

    def consider(lat, lon, what, ref):
        for key in grid.get((math.floor(lat * 100), math.floor(lon * 100)), ()):
            d = g.haversine_m((lat, lon), points[key])
            if d <= rl.TRAILHEAD_MAX_M and (best[key]["dist_m"] is None or d < best[key]["dist_m"]):
                best[key] = {"near": True, "what": what, "dist_m": round(d), "ref": ref}

    for pbf in args.pbf:
        print(pbf, flush=True)
        processor = (osmium.FileProcessor(pbf, osmium.osm.NODE | osmium.osm.WAY).with_locations("flex_mem")
                     .with_filter(osmium.filter.KeyFilter("highway", "amenity")))
        for obj in processor:
            tags = obj.tags
            if obj.is_node():
                if tags.get("highway") == "trailhead":
                    consider(obj.location.lat, obj.location.lon, "trailhead node", f"node/{obj.id}")
                elif tags.get("amenity") == "parking":
                    consider(obj.location.lat, obj.location.lon, "car park", f"node/{obj.id}")
                continue
            highway, parking = tags.get("highway"), tags.get("amenity") == "parking"
            if highway not in DRIVABLE and not parking:
                continue
            what = "car park" if parking else f"{highway} road"
            for n in obj.nodes:
                if n.location.valid():
                    consider(n.location.lat, n.location.lon, what, f"way/{obj.id}")
    Path(args.out).write_text(json.dumps(best, indent=1), encoding="utf-8")
    print(f"{sum(v['near'] for v in best.values())} of {len(best)} hand-picked starts are within 300 m of access")


def network_component(ways, trailhead, reach_m=300):
    """The ways connected (through shared nodes) to the one nearest the
    trailhead, if that one is within reach_m: the network the trailhead
    serves, without unrelated pistes nearby."""
    parent = list(range(len(ways)))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    seen = {}
    for i, way in enumerate(ways):
        for c in way["coords"]:
            k = (round(c[0], 7), round(c[1], 7))
            if k in seen:
                parent[find(i)] = find(seen[k])
            else:
                seen[k] = i
    if not ways:
        return []
    near = min(range(len(ways)), key=lambda i: min(g.haversine_m(trailhead, c) for c in ways[i]["coords"]))
    if min(g.haversine_m(trailhead, c) for c in ways[near]["coords"]) > reach_m:
        return []
    root = find(near)
    return [w for i, w in enumerate(ways) if find(i) == root]


def cmd_network(args):
    """A ski trail network (user rules 2026-12-11/12): every OSM way tagged
    piste:type=<type> connected to the trailhead, with its name, difficulty
    and lighting, plus map context (the lodge, access roads, rivers, the
    nearest town), stored as entry["network"] in trail_routes.json. Shown as
    a network with a note and the grooming report link; never a route, so no
    GPX, elevation chart or measures."""
    import osmium

    routes = json.loads(ROUTES.read_text(encoding="utf-8"))
    entry = routes["trails"][args.key]
    th = entry["trailhead_point"]
    trailhead = (th["lat"], th["lon"])
    s, w, n, e = bbox(*trailhead, args.radius_km)

    def inside(coords):
        return any(s <= la <= n and w <= lo <= e for la, lo in coords)

    ways, lodges, roads, rivers, towns = {}, [], [], [], []
    processor = (osmium.FileProcessor(args.pbf).with_locations("flex_mem")
                 .with_filter(osmium.filter.KeyFilter("piste:type", "highway", "waterway", "place", "name")))
    for obj in processor:
        tags = obj.tags
        if obj.is_node():
            if tags.get("place") == "town" and inside([(obj.location.lat, obj.location.lon)]):
                towns.append({"name": tags.get("name"), "at": [obj.location.lat, obj.location.lon]})
            continue
        if not obj.is_way():
            continue
        try:
            coords = [(nd.lat, nd.lon) for nd in obj.nodes]
        except osmium.InvalidLocationError:
            continue
        if not inside(coords):
            continue
        name = tags.get("name") or ""
        if tags.get("piste:type") == args.piste_type:
            ways[obj.id] = {"id": obj.id, "coords": coords, "tags": dict(tags)}
        if args.lodge_name and name == args.lodge_name:
            lodges.append({"ref": f"way/{obj.id}", "at": [sum(c[0] for c in coords) / len(coords),
                                                         sum(c[1] for c in coords) / len(coords)]})
        highway = tags.get("highway")
        if highway in ("motorway", "trunk", "primary", "secondary", "tertiary") or (name and name in args.road):
            roads.append({"name": name or None, "ref": tags.get("ref"), "highway": highway, "coords": coords})
        if tags.get("waterway") == "river" and name:
            rivers.append({"name": name, "coords": coords})

    part = network_component(list(ways.values()), trailhead)
    if not part:
        sys.exit(f"No {args.piste_type} pistes reach the trailhead of {args.key}.")
    features = rl.mark_major([rl.network_feature(w["tags"], w["coords"]) for w in part])
    length_km = round(sum(g.path_length_m(w["coords"]) for w in part) / 1000, 1)
    lodge = min(lodges, key=lambda l: g.haversine_m(l["at"], trailhead)) if lodges else None
    simple = lambda coords: [[round(p[0], 5), round(p[1], 5)] for p in g.simplify(list(coords), 10)]
    context = {
        "lodge": {"name": args.lodge_label, "at": [round(lodge["at"][0], 6), round(lodge["at"][1], 6)],
                  "ref": lodge["ref"]} if lodge else None,
        "roads": [{"name": r["name"], "ref": r["ref"], "highway": r["highway"], "line": simple(r["coords"])} for r in roads],
        "rivers": [{"name": r["name"], "line": simple(r["coords"])} for r in rivers],
        "town": min(towns, key=lambda t: g.haversine_m(t["at"], trailhead)) if towns else None,
    }
    network = {
        "label": "Ski trail network",
        "geojson": rl.to_network_geojson(features),
        "trailhead": [trailhead[0], trailhead[1]],
        "length_km": length_km,
        "note": args.note,
        "report_url": args.report_url,
        "report_label": args.report_label,
        "context": context,
        "checked_on": args.checked_on or date.today().isoformat(),
        "source": {"kind": "osm_network", **rl.SOURCES["osm_network"],
                   "detail": f"{len(part)} ways tagged piste:type={args.piste_type}, connected to the trailhead"},
    }
    counts = {d: round(sum(g.path_length_m(f["coords"]) for f in features if f["difficulty"] == d) / 1000, 1)
              for d in ("easy", "intermediate", "difficult", "unknown")}
    print(f"{entry['name']}: {len(part)} ways, {length_km} km; by difficulty {counts}; "
          f"lit {round(sum(g.path_length_m(f['coords']) for f in features if f['lit']) / 1000, 1)} km; "
          f"major {sorted({f['name'] for f in features if f['major']})}; lodge {bool(lodge)}, "
          f"{len(roads)} roads, {len(rivers)} rivers, town {context['town'] and context['town']['name']}")
    if args.dry_run:
        return
    entry["network"] = network
    ROUTES.write_text(json.dumps(routes, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"wrote {ROUTES}")


# ---------------------------------------------------------------- report

LABEL = {k: v["label"] for k, v in rl.SOURCES.items()}


def cmd_report(args):
    lines = json.loads(Path(args.lines).read_text(encoding="utf-8"))
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    from collections import Counter

    status = Counter(r["status"] for r in lines)
    by_source = Counter(r.get("source") for r in lines if r["status"] == "pass")
    unverified = [r for r in lines if r["status"] == "pass" and not r["distance_verified"]]
    coming_down = [r for r in lines if r["had_line"] and r["status"] == "fail"]
    new_maps = [r for r in lines if not r["had_line"] and r["status"] == "pass"]
    far = [r for r in lines if r["trailhead"]["from_catalogue_m"] > rl.FAR_TRAILHEAD_M]
    gain = [r for r in lines if r.get("gain_flag")]
    weak = [r for r in lines if r["trailhead"]["weak"]]
    summary = {
        "trails": len(lines), "pass": status["pass"], "fail": status["fail"],
        "by_source": {LABEL.get(k, k): v for k, v in by_source.items()},
        "distance_unverified": len(unverified), "maps_coming_down": len(coming_down), "new_maps": len(new_maps),
        "trailheads_over_1km_from_catalogue": len(far), "gain_flags": len(gain), "weak_trailheads": len(weak),
    }
    (out / "summary.json").write_text(json.dumps(summary, indent=1, ensure_ascii=False), encoding="utf-8")
    print(json.dumps(summary, indent=1, ensure_ascii=False))

    def write(name, header, rows):
        with open(out / name, "w", newline="", encoding="utf-8-sig") as f:
            w = csv.writer(f)
            w.writerow(header)
            w.writerows(rows)

    def reasons(r):
        return " | ".join(f"{LABEL.get(a['source'], a['source'])}"
                          + (f" ({a.get('method')})" if a.get("method") else "") + ": " + "; ".join(a.get("reasons") or [])
                          for a in r["attempts"] if not a.get("passed"))

    write("coverage.csv", ["rank", "trail", "province", "status", "source", "source detail", "hiked km", "published km",
                           "distance verified", "start m from trailhead", "trailhead source", "had a line before"],
          [[r["rank"], r["name"], r["province_code"], r["status"], LABEL.get(r.get("source"), ""), r.get("source_name") or "",
            r.get("hiked_km", ""), r["published_km"] or "", "" if r["status"] != "pass" else ("yes" if r["distance_verified"] else "no"),
            next((a["start_m"] for a in r["attempts"] if a.get("passed")), ""), r["trailhead"]["source"],
            "yes" if r["had_line"] else "no"] for r in lines])
    write("failures.csv", ["rank", "trail", "province", "had a line before", "reasons per source tried"],
          [[r["rank"], r["name"], r["province_code"], "yes" if r["had_line"] else "no", reasons(r)]
           for r in lines if r["status"] == "fail"])
    write("maps_coming_down.csv", ["rank", "trail", "province", "reasons per source tried"],
          [[r["rank"], r["name"], r["province_code"], reasons(r)] for r in coming_down])
    write("trailheads_far_from_catalogue.csv", ["rank", "trail", "metres from catalogue coordinate", "trailhead source",
                                                 "trailhead name", "OSM ref", "lat", "lon"],
          [[r["rank"], r["name"], r["trailhead"]["from_catalogue_m"], r["trailhead"]["source"], r["trailhead"]["name"] or "",
            r["trailhead"]["ref"] or "", r["trailhead"]["lat"], r["trailhead"]["lon"]] for r in far])
    write("gain_flags.csv", ["rank", "trail", "profile gain m", "compared m", "published gain m", "flag"],
          [[r["rank"], r["name"], r.get("profile_gain_m"), r.get("gain_compared_m"), r.get("published_gain_m"), r["gain_flag"]]
           for r in gain])
    write("distance_unverified.csv", ["rank", "trail", "source", "hiked km"],
          [[r["rank"], r["name"], LABEL.get(r["source"]), r["hiked_km"]] for r in unverified])
    print(f"Tables in {out}")


# ---------------------------------------------------------------- apply

def route_record(r, checked_on):
    source = rl.SOURCES[r["source"]]
    record = {
        "geojson": r["geojson"],
        "trailhead": [r["trailhead"]["lat"], r["trailhead"]["lon"], r.get("trailhead_m")],
        "high_point": r.get("high_point"),
        "profile": r.get("profile") or [],
        "hiked_km": r["hiked_km"],
        "route_type": r["route_type"],
        "distance_verified": r["distance_verified"],
        "checked_on": checked_on,
        "source": {"kind": r["source"], "label": source["label"], "detail": r.get("source_name"),
                   "ref": r.get("source_ref"), "dataset_url": source["dataset_url"], "licence": source["licence"],
                   "licence_url": source["licence_url"], "attribution": source["attribution"]},
        "elevation_source": rl.ELEVATION_SOURCE,
    }
    if r.get("osm_ways"):
        record["osm_ways"] = r["osm_ways"]
    return record


def cmd_apply(args):
    lines = json.loads(Path(args.lines).read_text(encoding="utf-8"))
    payload = json.loads(ROUTES.read_text(encoding="utf-8"))
    trails = payload["trails"]
    checked_on = args.checked_on or date.today().isoformat()
    added = replaced = removed = 0
    for r in lines:
        entry = trails.get(r["key"])
        if entry is None:
            entry = trails[r["key"]] = {"name": r["name"], "province_code": r["province_code"]}
        th = r["trailhead"]
        if "forecast_point" not in entry:
            # The forecast keeps the point it used before (null: the trail's
            # coordinates) until the user decides to move it to the trailhead.
            entry["forecast_point"] = (entry.get("route") or {}).get("trailhead")
        entry["trailhead_point"] = {"lat": th["lat"], "lon": th["lon"], "source": th["source"], "ref": th["ref"],
                                    "name": th["name"], "checked_on": checked_on}
        for extra in ("note", "access"):
            if th.get(extra):
                entry["trailhead_point"][extra] = th[extra]
        had = bool((entry.get("route") or {}).get("line") or (entry.get("route") or {}).get("geojson"))
        if r["status"] in ("pass", "keep_pending"):
            entry["route"] = route_record(r, checked_on)
            if r["status"] == "keep_pending":
                entry["route"]["awaiting_official_distance"] = True
            added += not had
            replaced += had
        else:
            if had:
                removed += 1
            entry["route"] = {}
    attribution = payload["meta"].setdefault("attribution", [])
    for source in rl.SOURCES.values():
        line = f"{source['label']}: {source['attribution']}"
        if line not in attribution:
            attribution.append(line)
    payload["meta"]["routes_checked_on"] = checked_on
    ROUTES.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"Routes: {added} new, {replaced} replaced, {removed} removed; wrote {ROUTES} ({ROUTES.stat().st_size // 1024} KB)")


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="command", required=True)
    f = sub.add_parser("fetch-official")
    f.add_argument("--pc", required=True)
    f.add_argument("--out", required=True)
    f.add_argument("--refresh", action="store_true")
    b = sub.add_parser("build")
    b.add_argument("--osm", required=True)
    b.add_argument("--official", required=True)
    b.add_argument("--out", required=True)
    b.add_argument("--only", nargs="*")
    b.add_argument("--no-dem", action="store_true")
    b.add_argument("--all-attempts", action="store_true", help="try every source, not just up to the first pass")
    b.add_argument("--access", help="access.json from the access command (car parks, trailheads, roads near hand-picked starts)")
    x = sub.add_parser("access", help="find car parks, trailhead nodes and drivable roads near hand-picked starts")
    x.add_argument("lines")
    x.add_argument("--pbf", nargs="+", required=True)
    x.add_argument("--out", required=True)
    n = sub.add_parser("network", help="a groomed ski trail network from OSM pistes, drawn as a network")
    n.add_argument("key", help="trail key in trail_routes.json, e.g. canmore-nordic-centre-ski-trails-ab")
    n.add_argument("--pbf", required=True)
    n.add_argument("--radius-km", type=float, default=6.0)
    n.add_argument("--piste-type", default="nordic")
    n.add_argument("--note", required=True)
    n.add_argument("--report-url")
    n.add_argument("--report-label")
    n.add_argument("--checked-on")
    n.add_argument("--lodge-name", help='exact OSM name of the lodge building, e.g. "Canmore Nordic Centre Day Lodge"')
    n.add_argument("--lodge-label", default="Day Lodge")
    n.add_argument("--road", nargs="*", default=[], help="extra road names to draw (the access road)")
    n.add_argument("--dry-run", action="store_true")
    r = sub.add_parser("report")
    r.add_argument("lines")
    r.add_argument("--out", required=True)
    a = sub.add_parser("apply")
    a.add_argument("lines")
    a.add_argument("--checked-on")
    args = parser.parse_args()
    {"fetch-official": cmd_fetch_official, "build": cmd_build, "report": cmd_report, "apply": cmd_apply,
     "access": cmd_access, "network": cmd_network}[args.command](args)


if __name__ == "__main__":
    main()
