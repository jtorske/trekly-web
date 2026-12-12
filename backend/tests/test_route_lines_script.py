"""scripts/route_lines.py helpers that don't need OSM extracts or the network."""

import importlib.util
from pathlib import Path

_spec = importlib.util.spec_from_file_location(
    "route_lines_script", Path(__file__).resolve().parents[1] / "scripts" / "route_lines.py")
script = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(script)


def test_parks_canada_parts_repeated_under_other_ids_are_kept_once():
    a = {"names": ["Tramline"], "coords": [[51.0, -116.0], [51.001, -116.001]], "ref": 1}
    same = {"names": ["Tramline"], "coords": [[51.0, -116.0], [51.001, -116.001]], "ref": 2}
    reversed_ = {"names": ["Tramline"], "coords": [[51.001, -116.001], [51.0, -116.0]], "ref": 3}
    other = {"names": ["Tramline"], "coords": [[51.001, -116.001], [51.002, -116.0]], "ref": 4}
    assert [p["ref"] for p in script.dedupe_parts([a, same, reversed_, other])] == [1, 4]


def test_network_component_keeps_only_what_reaches_the_trailhead():
    joined = [{"id": 1, "coords": [(51.0, -115.0), (51.01, -115.0)]},
              {"id": 2, "coords": [(51.01, -115.0), (51.02, -115.01)]}]
    stray = [{"id": 3, "coords": [(51.05, -115.05), (51.06, -115.05)]}]
    assert [w["id"] for w in script.network_component(joined + stray, (51.0, -115.0))] == [1, 2]
    assert script.network_component(joined, (51.5, -115.0)) == []  # trailhead too far from any piste
