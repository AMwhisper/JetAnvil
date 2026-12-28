"""Validate the shape emitted by the original collector before normalizing rows."""

import re

from ..structure import validator
from .graph import UPSTREAM

TABLES = ("orin_nano", "pytorch_all", "common_arm64", "local_sw")
_PAGES = {
    "archive": "https://developer.nvidia.com/embedded/jetpack-archive",
    "torch": ("https://docs.nvidia.com/deeplearning/frameworks/"
              "install-pytorch-jetson-platform-release-notes/pytorch-jetson-rel.html"),
}


def _object(value, path: str, required: set[str], optional=()):
    if not isinstance(value, dict):
        raise ValueError(f"{path}: expected an object")
    missing = required.difference(value)
    extra = set(value).difference(required, optional)
    if missing or extra:
        raise ValueError(f"{path}: missing {sorted(missing)}, unexpected {sorted(extra)}")


def _strings(row: dict, path: str, nullable=()):
    for key, value in row.items():
        if key in nullable and value is None:
            continue
        if not isinstance(value, str) or not value.strip():
            raise ValueError(f"{path}/{key}: expected nonempty text")


def check_legacy(data: dict) -> None:
    _object(data, "/", {"schema", "generated", "sources", "apt_suite", *TABLES})
    if type(data["schema"]) is not int or data["schema"] != 1:
        raise ValueError("/schema: expected Registry 0.1 (schema 1)")
    if not validator().evolve(schema={"$ref": "#/$defs/Time"}).is_valid(data["generated"]):
        raise ValueError("/generated: expected a timestamp with timezone")
    if not isinstance(data["apt_suite"], str) or not re.fullmatch(r"r[0-9]+\.[0-9]+", data["apt_suite"]):
        raise ValueError("/apt_suite: expected rMAJOR.MINOR")
    _object(data["sources"], "/sources", set(UPSTREAM))
    for name, source in data["sources"].items():
        path = f"/sources/{name}"
        _object(source, path, {"url", "sha256"})
        _strings(source, path)
        if name in _PAGES and source["url"] != _PAGES[name]:
            raise ValueError(f"{path}/url: unexpected Registry 0.1 source")
        if not re.fullmatch("[0-9a-f]{64}", source["sha256"]):
            raise ValueError(f"{path}/sha256: invalid digest")

    for table in TABLES:
        if not isinstance(data[table], list):
            raise ValueError(f"/{table}: expected an array")
        if table != "local_sw" and not data[table]:
            raise ValueError(f"/{table}: missing collector rows")
        for i, row in enumerate(data[table]):
            path = f"/{table}/{i}"
            if table == "orin_nano":
                _object(row, path, {"jetpack", "l4t", "hardware"})
                _strings(row, path)
            elif table == "pytorch_all":
                _object(row, path, {"torch", "container", "wheel", "jetpack"})
                _strings(row, path, nullable=("torch", "container", "wheel"))
            elif table == "common_arm64":
                _object(row, path, {"Package", "Version", "Architecture", "Filename", "SHA256"},
                        optional=("Depends", "Conflicts"))
                _strings(row, path)
                if not re.fullmatch("[0-9a-f]{64}", row["SHA256"]):
                    raise ValueError(f"{path}/SHA256: invalid digest")
            else:
                _object(row, path, {"file", "schema", "components"})
                if not isinstance(row["components"], list):
                    raise ValueError(f"{path}/components: expected an array")
