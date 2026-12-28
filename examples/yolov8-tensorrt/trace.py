"""Trace two native GPU scenarios against one evidence snapshot. No model execution."""

import argparse
import json
import re
import subprocess
from collections import defaultdict
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[2]
SNAPSHOT = ROOT / "data/snapshots/registry-v2-jetpack-6.2.1.json"
SCOPE = {"architectures": "arm64", "modes": "native",
         "hardwareRefs": "hw:nvidia:jetson-orin-nano-series",
         "releaseRefs": "release:nvidia:jetpack:6.2.1:ga",
         "platformRefs": "platform:nvidia:l4t:36.4.4"}


def trace(graph, phase, needs, *, fp16=False):
    """The frozen example has one declared provider per capability. Never choose arbitrarily."""
    offers = defaultdict(list)
    requirements = defaultdict(list)
    providers = {r["id"]: r for r in graph["providers"]}
    artifacts = {r["id"]: r for r in graph["artifacts"]}
    for edge in graph["relations"]:
        if edge["predicate"] not in {"provides", "requires"}:
            continue
        if phase not in edge["constraints"]["phases"]:
            continue
        if any(value not in edge["scope"].get(key, []) for key, value in SCOPE.items()):
            continue
        cap = edge["object"]["ref"]
        if edge["predicate"] == "requires":
            requirements[edge["subject"]].append(cap)
        elif cap != "tensorrt.engine.build" or not fp16 or "fp16" in edge["constraints"].get("precisions", []):
            offers[cap].append(edge["subject"])
    result = {}
    pending = list(needs)
    while pending:
        cap = pending.pop()
        if cap in result:
            continue
        if len(offers[cap]) != 1:
            raise ValueError(f"expected one provider for {phase}/{cap}: {offers[cap]}")
        provider = providers[offers[cap][0]]
        deb = artifacts[provider["artifactRef"]]
        file, = [item for item in deb["files"] if item["path"] == provider["filePath"]]
        result[cap] = {
            "provider": provider["id"], "package": deb["packageName"], "version": deb["packageVersion"],
            "packageSha256": deb["digests"]["sha256"], "needed": file["needed"],
            "file": file["path"], "member": file["member"], "sha256": file["sha256"],
            "requires": sorted(requirements[provider["id"]]),
        }
        pending.extend(result[cap]["requires"])
    return result


def simulate(graph, requirements, installed=()):
    """A regression experiment on a synthetic arm64 status file, with no live APT sources."""
    rows = {e["raw"]["SHA256"]: e["raw"] for e in graph["evidence"]
            if e["locator"].get("pointer", "").startswith("/rows/")}
    selected = {f"{entry['package']}={entry['version']}" for entry in requirements.values()}
    if not selected or any(not re.fullmatch(r"[a-z0-9][a-z0-9+.-]+=[A-Za-z0-9.+:~-]+", name)
                           for name in selected):
        raise ValueError("invalid package coordinate")
    with TemporaryDirectory() as tmp:
        root = Path(tmp)
        for folder in ["empty", "lists/partial", "cache/archives/partial"]:
            (root / folder).mkdir(parents=True)
        status = []
        paragraphs = []
        for row in rows.values():
            section = "\n".join(f"{k}: {v}" for k, v in row.items() if k != "_index")
            paragraphs.append(section)
            if row["Package"] in installed:
                status.append(section + "\nStatus: install ok installed")
        if len(status) != len(installed):
            raise ValueError("the synthetic status needs exactly one version per installed package")
        (root / "status").write_text("\n\n".join(status) + "\n\n" if status else "")
        (root / "sources.list").write_text("deb [arch=arm64] file:/jetanvil-local frozen main\n")
        packages = root / "lists/_jetanvil-local_dists_frozen_main_binary-arm64_Packages"
        packages.write_text("\n\n".join(paragraphs) + "\n\n")
        config = root / "apt.conf"
        config.write_text(f'''APT::Architecture "arm64";
APT::Architectures {{ "arm64"; }};
Dir::Etc "{root}";
Dir::Etc::sourcelist "sources.list";
Dir::Etc::sourceparts "empty";
Dir::Etc::parts "empty";
Dir::Etc::main "empty.conf";
Dir::Etc::preferencesparts "empty";
Dir::State "{root}";
Dir::State::status "{root}/status";
Dir::State::lists "{root}/lists";
Dir::Cache "{root}/cache";
Dir::Cache::pkgcache "";
Dir::Cache::srcpkgcache "";
''')
        result = subprocess.run(
            ["apt-get", "--simulate", "--no-download", "--no-remove", "--no-install-recommends",
             "install", *sorted(selected)], capture_output=True, text=True,
            env={"LC_ALL": "C", "PATH": "/usr/bin:/bin", "APT_CONFIG": str(config)},
        )
        if result.returncode:
            raise ValueError(result.stderr or result.stdout)
        return sorted(line.split()[1] for line in result.stdout.splitlines() if line.startswith("Inst "))


def unmatched_needed(graph, packages):
    """Check library names only within the inspected subset of a simulated package set."""
    files = [f for a in graph["artifacts"] if a["packageName"] in packages for f in a.get("files", [])]
    names = {Path(f["path"]).name for f in files}
    return sorted({lib for f in files for lib in f["needed"]} - names)


def example(graph, *, plugins=False, apt=False):
    extra = ["tensorrt.plugins"] if plugins else []
    build = trace(graph, "build", ["tensorrt.engine.build", *extra], fp16=True)
    run = trace(graph, "run", ["cuda.runtime", "tensorrt.runtime", *extra])
    result = {
        "snapshotId": graph["metadata"]["snapshotId"],
        "target": "JetPack 6.2.1 / Orin Nano 8GB (assumed), native arm64",
        "model": "YOLOv8 ONNX opset 17, 1x3x640x640 (assumed)",
        "precision": "prefer_fp16", "deviceVerified": False,
        "orin-nano-dev": {"build": build, "run": run},
        "orin-nano-release": {"requireExistingEngine": True, "run": run},
    }
    if apt:
        # Empty status deliberately includes base OS and driver packages.
        initial = simulate(graph, run)
        dev = simulate(graph, {**build, **run})
        result["aptSimulation"] = {
            "initialStatus": "empty", "release": initial, "dev": dev,
            "devAfterRelease": simulate(graph, {**build, **run}, installed=set(initial)),
            "devOnly": sorted(set(dev) - set(initial)),
            "releaseOnly": sorted(set(initial) - set(dev)),
            "unmatchedNeeded": {"release": unmatched_needed(graph, initial),
                                "dev": unmatched_needed(graph, dev)},
        }
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--plugins", action="store_true", help="assume a standard plugin is required")
    parser.add_argument("--simulate", action="store_true", help="run an isolated apt-get simulation")
    args = parser.parse_args()
    snapshot = json.loads(SNAPSHOT.read_bytes())
    print(json.dumps(example(snapshot, plugins=args.plugins, apt=args.simulate), indent=2))
