"""Every text file the backend and its scripts read or write names UTF-8.

Without an encoding, Python uses the platform's: cp1252 on Windows, where
the import scripts run. A UTF-8 credit like "Jakub Fryš" read that way
becomes "Jakub FryÅ¡", and written back, it is stored broken.
"""
import ast
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TEXT_METHODS = {"read_text", "write_text"}


def _mode(call: ast.Call) -> str:
    if len(call.args) > 1 and isinstance(call.args[1], ast.Constant):
        return str(call.args[1].value)
    for kw in call.keywords:
        if kw.arg == "mode" and isinstance(kw.value, ast.Constant):
            return str(kw.value.value)
    return "r"


def unencoded_text_io(source: str) -> list[int]:
    """Lines with open() in text mode, or Path.read_text / write_text, and no encoding."""
    lines = []
    for node in ast.walk(ast.parse(source)):
        if not isinstance(node, ast.Call) or any(kw.arg == "encoding" for kw in node.keywords):
            continue
        func = node.func
        if isinstance(func, ast.Name) and func.id == "open" and "b" not in _mode(node):
            lines.append(node.lineno)
        elif isinstance(func, ast.Attribute) and func.attr in TEXT_METHODS:
            lines.append(node.lineno)
    return lines


def test_the_check_catches_unencoded_text_io():
    assert unencoded_text_io("open('a.json')\nPath('x').read_text()\nopen('b', 'w')\n") == [1, 2, 3]
    assert unencoded_text_io("open('a', 'rb')\nopen('a', encoding='utf-8')\np.write_text(s, encoding='utf-8')\n") == []


def test_backend_text_io_names_utf8():
    found = []
    for folder in ("app", "scripts", "tests"):
        for path in sorted((ROOT / folder).rglob("*.py")):
            for line in unencoded_text_io(path.read_text(encoding="utf-8")):
                found.append(f"{path.relative_to(ROOT)}:{line}")
    assert found == [], "Pass encoding=\"utf-8\": " + ", ".join(found)
