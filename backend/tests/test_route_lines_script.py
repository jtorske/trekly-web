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
