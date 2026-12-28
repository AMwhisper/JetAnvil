"""Map the partial Jetson common binary index captured by Registry 0.1."""

from __future__ import annotations

from typing import TYPE_CHECKING

from ..structure import validator

if TYPE_CHECKING:
    from .graph import Graph


_BASE_URL = "https://repo.download.nvidia.com/jetson/common/"
_PROFILES = {
    "nvidia-jetpack": "full",
    "nvidia-jetpack-dev": "dev",
    "nvidia-jetpack-runtime": "runtime",
}
_PREDICATES = {"Depends": "depends_on", "Conflicts": "conflicts_with"}


def _selector(name: str, version: str, operator: str) -> dict:
    package, colon, architecture = name.partition(":")
    selector = {"packageName": package}
    if colon:
        selector["architecture"] = architecture
    if operator:
        # libapt normalizes the strict Debian operators to single characters.
        selector["operator"] = {"<": "<<", ">": ">>"}.get(operator, operator)
        selector["version"] = version
    return selector


def _expression(raw: str, field: str, path: str) -> dict:
    try:
        import apt_pkg
    except ImportError as exc:
        raise ValueError(f"{path}: install python3-apt for the active system Python") from exc

    try:
        # Keep multi-arch qualifiers and parse for the index, even on x86 hosts.
        groups = apt_pkg.parse_depends(raw, False, "arm64")
    except (ValueError, apt_pkg.Error) as exc:
        raise ValueError(f"{path}: invalid Debian dependency: {exc}") from exc

    # libapt can silently ignore a dangling comma, unfinished OR group or NUL suffix.
    if ("\x00" in raw or len(groups) != raw.count(",") + 1
            or sum(map(len, groups)) != len(groups) + raw.count("|")):
        raise ValueError(f"{path}: incomplete Debian expression")
    if field == "Conflicts" and any(len(group) != 1 for group in groups):
        raise ValueError(f"{path}: Conflicts requires independent conditions")
    # libapt may fold a malformed operator into the version as an implicit equality.
    for group in groups:
        for _, version, _ in group:
            if any(char.isspace() or char in "<>=!" for char in version):
                raise ValueError(f"{path}: invalid comparison or version {version!r}")
    expression = {
        "kind": "deb",
        "raw": raw,
        "groups": [{"anyOf": [_selector(*item) for item in group]} for group in groups],
    }
    contract = validator().evolve(schema={"$ref": "#/$defs/DebExpression"})
    error = next(contract.iter_errors(expression), None)
    if error:
        raise ValueError(f"{path}: {error.message}")
    return expression


def map_debian(graph: Graph, legacy: dict) -> None:
    """Retain unavailable dependencies as selectors, with no cross-table inference."""
    suite = legacy["apt_suite"]
    if legacy["sources"]["apt"]["url"] != f"{_BASE_URL}dists/{suite}/main/binary-arm64/Packages.gz":
        raise ValueError("/sources/apt/url: expected the Jetson common arm64 index for /apt_suite")

    source = graph.evidence("/sources/apt")
    repository = graph.add(
        "repositories", name="NVIDIA Jetson common", kind="apt", vendor="nvidia",
        family="jetson", component="common", baseUrl=_BASE_URL, evidenceRefs=[source],
    )
    index = graph.add(
        "repositoryIndexes", name=f"{suite} main arm64", repositoryRef=repository,
        snapshotRef=graph.upstream["apt"], suite=suite, component="main",
        architecture="arm64", coverage="partial", evidenceRefs=[source],
    )
    coordinate_schema = validator().evolve(schema={"$ref": "#/$defs/DebCoordinate"})
    declarations = {}
    for number, row in enumerate(legacy["common_arm64"]):
        path = f"/common_arm64/{number}"
        if row["Architecture"] not in {"arm64", "all"}:
            raise ValueError(f"{path}/Architecture: expected arm64 or all")
        # A single binary in one index cannot declare two different dependency sets.
        declaration = tuple(row.get(field) for field in _PREDICATES)
        if declarations.setdefault(row["SHA256"], declaration) != declaration:
            raise ValueError(f"{path}: conflicting dependency fields for the same SHA256")
        proof = graph.evidence(path)
        package = row["Package"]
        version = row["Version"]
        coordinate = {
            "packageName": package, "packageVersion": version, "architecture": row["Architecture"],
        }
        error = next(coordinate_schema.iter_errors(coordinate), None)
        if error:
            raise ValueError(f"{path}: invalid package coordinate: {error.message}")
        artifact = graph.add(
            "artifacts", name=package, format="deb", digests={"sha256": row["SHA256"]},
            integrityStatus="declared", filename=row["Filename"], evidenceRefs=[proof], **coordinate,
        )
        graph.relate(artifact, "listed_in", index, proof, basis="observed")
        for field, predicate in _PREDICATES.items():
            if field in row:
                obj = _expression(row[field], field, f"{path}/{field}")
                graph.relate(artifact, predicate, obj, proof)
        if profile := _PROFILES.get(package):
            graph.add(
                "stacks", name=f"JetPack {profile} {version}", vendor="nvidia", key="jetpack",
                profile=profile, version=version, definition={"kind": "metapackage", "root": coordinate},
                evidenceRefs=[proof],
            )
