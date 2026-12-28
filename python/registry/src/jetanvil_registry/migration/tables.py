"""JetPack archive scopes and PyTorch distribution declarations."""

import re

from .graph import Graph


def _jetpack(text: str, path: str, *, allow_series: bool = False) -> tuple[str, str]:
    version, _, suffix = text.partition(" ")
    channel = {"": "ga", "DP": "dp", "Developer Preview": "dp"}.get(suffix)
    if not channel or not re.fullmatch(r"[0-9]+\.[0-9]+(?:\.(?:[0-9]+|x))?", version):
        raise ValueError(f"{path}/jetpack: unrecognized JetPack label {text!r}")
    if version.endswith(".x") and not allow_series:
        raise ValueError(f"{path}/jetpack: a release requires an exact version")
    return version, channel


def map_archive(graph: Graph, legacy: dict) -> None:
    for i, row in enumerate(legacy["orin_nano"]):
        path = f"/orin_nano/{i}"
        proof = graph.evidence(path)
        version, channel = _jetpack(row["jetpack"], path)
        release = graph.add(
            "releases", name=f"JetPack {version}" + (" DP" if channel == "dp" else ""),
            vendor="nvidia", product="jetpack", version=version, channel=channel,
            channelBasis="explicit" if channel == "dp" else "normalized", evidenceRefs=[proof],
        )
        l4t = row["l4t"]
        if not re.fullmatch(r"[0-9]+\.[0-9]+(?:\.[0-9]+)?", l4t):
            raise ValueError(f"{path}/l4t: unrecognized L4T version {l4t!r}")
        platform = graph.add("platforms", name=f"L4T {l4t}", vendor="nvidia", kind="l4t",
                             version=l4t, versionScheme="nvidia", evidenceRefs=[proof])
        hardware = []
        for entry in row["hardware"].split(","):
            name = entry.strip()
            if not name:
                continue  # Some original rows have a trailing comma.
            if not name.lower().endswith(" series"):
                raise ValueError(f"{path}/hardware: unrecognized series {name!r}")
            hardware.append(graph.add(
                "hardware", name=name, kind="series", vendor="nvidia",
                key="-".join(name.lower().split()), evidenceRefs=[proof],
            ))
        if not hardware:
            raise ValueError(f"{path}/hardware: missing hardware scope")
        graph.relate(release, "targets_platform", platform, proof,
                     scope={"hardwareRefs": list(dict.fromkeys(hardware))})


def _labels(text: str) -> tuple[list[str], list[str]]:
    # A comma without a following space may itself be part of a malformed label.
    labels, fragments = [], []
    for token in text.split(", "):
        if re.fullmatch(r"[0-9]{2}\.(?:0[1-9]|1[0-2])", token):
            labels.append(token)
        else:
            fragments.append(token)
    return labels, fragments


def map_pytorch(graph: Graph, legacy: dict) -> None:
    for i, row in enumerate(legacy["pytorch_all"]):
        path = f"/pytorch_all/{i}"
        proof = graph.evidence(path)
        version, channel = _jetpack(row["jetpack"], path, allow_series=True)
        target = {
            "kind": "releaseSelector", "product": "jetpack", "vendor": "nvidia",
            "match": "series" if version.endswith(".x") else "exact",
            "version": version, "channel": channel,
        }
        software = graph.add("software", name="PyTorch", vendor="pytorch", key="pytorch",
                             category="framework", evidenceRefs=[proof])
        build = {}
        if row["torch"] not in (None, "-"):
            build["buildRef"] = graph.add(
                "builds", softwareRef=software, versionRaw=row["torch"],
                name=f"PyTorch {row['torch']}", versionScheme="pep440", evidenceRefs=[proof],
            )
        for medium in ("container", "wheel"):
            if row[medium] in (None, "-"):
                continue
            labels, fragments = _labels(row[medium])
            refs = [proof]
            if fragments:
                refs.append(graph.evidence(f"{path}/{medium}", fragments=fragments,
                                           status="partial" if labels else "unparsed"))
            for label in labels:
                dist = graph.add(
                    "distributions", softwareRef=software, publisher="nvidia",
                    channel=medium, releaseLabel=label, name=f"NVIDIA PyTorch {medium} {label}",
                    evidenceRefs=refs, **build,
                )
                graph.relate(dist, "supports", target, refs,
                             parse_status="partial" if fragments else "parsed")
