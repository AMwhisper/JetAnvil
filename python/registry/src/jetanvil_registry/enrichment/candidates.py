"""ARM64 APT candidate coverage, not a choice of packages to co-install."""

from collections import defaultdict, deque
from operator import itemgetter
import re

_ORDER = itemgetter("_index", "Package", "Version", "SHA256")
_FIELDS = ("Depends", "Pre-Depends")
_BSP = re.compile(r"(?:^|-)36\.4\.4(?:-|$)")


def _in_scope(row: dict) -> bool:
    if row["Architecture"] not in {"arm64", "all"}:
        return False
    # Kernel builds prefix the BSP with a kernel version. The CUDA debugging
    # support package instead uses a CUDA version, independent of the BSP.
    name = row["Package"]
    if name.startswith(("nvidia-l4t-", "nvidia-igx-")) and name != "nvidia-l4t-cudadebuggingsupport":
        return bool(_BSP.search(row["Version"]))
    return True


def _group_text(group):
    return [name if not op else f"{name} ({op * 2 if op in ('<', '>') else op} {version})"
            for name, version, op in group]


class _Catalog:
    def __init__(self, rows: list[dict], roots: set[str]):
        try:
            import apt_pkg
        except ImportError as exc:
            raise ValueError("candidate checks require python3-apt for the active system Python") from exc
        apt_pkg.init()
        self.apt = apt_pkg
        self.rows = {}
        self.packages = defaultdict(list)
        for row in rows:
            if not _in_scope(row):
                continue
            digest = row["SHA256"]
            if digest in self.rows:
                if self.rows[digest] != row:
                    raise ValueError(f"conflicting index rows for SHA256 {digest}")
                continue
            self.rows[digest] = row
            self.packages[row["Package"]].append((digest, row["Version"], False))
            for group in self._parse(row, "Provides"):
                if len(group) != 1 or group[0][2] not in ("", "="):
                    raise ValueError(f"{row['Package']}: invalid Provides alternatives or version")
                name, version, _ = group[0]
                self.packages[name].append((digest, version, True))
        if missing := roots.difference(self.rows):
            raise ValueError(f"absent or out-of-scope APT roots: {sorted(missing)}")

    def _parse(self, row, field):
        if field not in row:
            return []
        raw = row[field]
        try:
            parsed = self.apt.parse_depends(raw, False, "arm64")
        except (ValueError, self.apt.Error) as exc:
            raise ValueError(f"{row['Package']}/{field}: {exc}") from exc
        if ("\0" in raw or len(parsed) != 1 + raw.count(",")
                or sum(map(len, parsed)) != len(parsed) + raw.count("|")):
            raise ValueError(f"{row['Package']}/{field}: incomplete declaration")
        return parsed

    def _matches(self, atom):
        qualified, required, op = atom
        name, _, arch = qualified.partition(":")
        if arch not in ("", "arm64", "native", "any"):
            return
        for digest, version, virtual in self.packages.get(name, ()):
            row = self.rows[digest]
            if arch == "any" and row.get("Multi-Arch") != "allowed":
                continue
            # A non-versioned Provides does not inherit the owner's version.
            if op and (not version or not self.apt.check_dep(version, op, required)):
                continue
            yield digest, (name, row["Package"], digest, version) if virtual else None

    def groups(self, digest):
        row = self.rows[digest]
        for field in _FIELDS:
            for number, group in enumerate(self._parse(row, field)):
                matches = [pair for atom in group for pair in self._matches(atom)]
                yield field, number, group, matches


def select_rows(rows: list[dict], roots: set[str]) -> list[dict]:
    """Collect every reachable candidate, including alternatives and virtual providers."""
    catalog = _Catalog(rows, roots)
    selected = set(roots)
    queue = deque(sorted(roots))
    while queue:
        digest = queue.popleft()
        for field, _, group, matches in catalog.groups(digest):
            if not matches:
                name = catalog.rows[digest]["Package"]
                raise ValueError(f"{name}/{field}: no candidate for {' | '.join(_group_text(group))}")
            for candidate, _ in matches:
                if candidate not in selected:
                    selected.add(candidate)
                    queue.append(candidate)
    return sorted((catalog.rows[key] for key in selected), key=_ORDER)


def coverage(rows: list[dict], roots: set[str]) -> dict:
    """Measure the direct declarations of roots against all in-scope rows."""
    catalog = _Catalog(rows, roots)
    groups = atoms = 0
    gaps, names, virtual = [], set(), set()
    for digest in sorted(roots):
        for field, number, group, matches in catalog.groups(digest):
            groups += 1
            atoms += len(group)
            names.update(name.partition(":")[0] for name, _, _ in group)
            virtual.update(proof for _, proof in matches if proof)
            if not matches:
                gaps.append({"subject": digest, "package": catalog.rows[digest]["Package"],
                             "field": field, "group": number, "alternatives": _group_text(group)})
    return {
        "groups": groups, "atoms": atoms, "missingGroups": gaps,
        "missingNames": sorted(names.difference(catalog.packages)),
        "virtualMatches": [
            {"name": name, "package": package, "sha256": digest, "version": version}
            for name, package, digest, version in sorted(virtual)
        ],
    }
