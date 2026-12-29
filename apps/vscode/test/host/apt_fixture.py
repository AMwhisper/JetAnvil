"""Rootless APT test database with an offline repository of inert, data-only packages."""
import json
import os
from pathlib import Path
import subprocess


def create(root):
    if os.geteuid() == 0 or not root.is_absolute() or not root.name.startswith("jetanvil-loopback-"):
        raise ValueError("Use an unprivileged account and the temporary SSH test directory.")
    base = root / "apt"
    repo = base / "repo"
    image = base / "image"
    status = image / "var/lib/dpkg/status"
    for path in (repo, base / "empty", base / "cache/archives/partial", base / "lists/partial",
                 base / "logs", status.parent / "updates", status.parent / "info"):
        path.mkdir(parents=True, exist_ok=True)
    status.touch()
    for name, dependency in (("ja-shared", "ja-leaf"), ("ja-leaf", None), ("ja-camera", "ja-shared")):
        pkg = base / name
        (pkg / "DEBIAN").mkdir(parents=True)
        control = (f"Package: {name}\nVersion: 1.2-1\nArchitecture: all\n"
                   "Maintainer: JetAnvil <example@example.org>\nDescription: Offline dependency probe\n")
        if dependency:
            control += f"Depends: {dependency} (= 1.2-1)\n"
        (pkg / "DEBIAN/control").write_text(control)
        target = pkg / "usr/share/jetanvil-test"
        target.mkdir(parents=True)
        (target / name).write_text("installed\n")
        subprocess.run(["/usr/bin/dpkg-deb", "--build", pkg, repo / (name + ".deb")],
                       check=True, stdout=subprocess.DEVNULL)
    with (repo / "Packages").open("wb") as output:
        subprocess.run(["/usr/bin/dpkg-scanpackages", "."], cwd=repo, check=True, stdout=output)
    (base / "sources.list").write_text(f"deb [trusted=yes] {repo.as_uri()} ./\n")
    config = base / "apt.conf"
    # APT_CONFIG loads first, before any host configuration fragments or hooks.
    if not str(base).isascii() or any(c in str(base) for c in ' \n"\\;'):
        raise ValueError("Choose a simple local TMPDIR for the APT test.")
    config.write_text(f'''Dir "{base}/";
Dir::Etc "{base}/";
Dir::Etc::main "/dev/null";
Dir::Etc::parts "{base}/empty/";
Dir::Etc::sourceparts "{base}/empty/";
Dir::Etc::sourcelist "{base}/sources.list";
Dir::Etc::preferencesparts "{base}/empty/";
Dir::State "{base}/";
Dir::State::lists "{base}/lists/";
Dir::State::status "{status}";
Dir::Cache "{base}/cache/";
Dir::Log "{base}/logs/";
Dir::Bin::dpkg "/usr/bin/dpkg";
Dir::Bin::Methods "/usr/lib/apt/methods";
Dir::Bin::Solvers "/usr/lib/apt/solvers";
Dir::Bin::Planners "/usr/lib/apt/planners";
DPkg::Options {{ "--root={image}"; "--force-not-root"; "--log={base}/logs/dpkg.log"; }};
Acquire::Languages "none";
''')
    prefix = ("/usr/bin/env", "APT_CONFIG=" + str(config))
    apt = (*prefix, "/usr/bin/apt-get")
    subprocess.run([*apt, "update"], check=True, stdout=subprocess.DEVNULL, cwd=base,
                   env={"PATH": "/usr/bin:/bin", "LC_ALL": "C"})
    return {"APT_GET": apt, "APT_CACHE": (*prefix, "/usr/bin/apt-cache"),
            "APT_DPKG_QUERY": ("/usr/bin/dpkg-query", "--admindir=" + str(status.parent)),
            "APT_PRIVILEGE": ()}


def isolated_bundle(expected, commands):
    """After validating the received VSIX payload, change only test binary prefixes."""
    source = expected["runner"]
    for name, command in commands.items():
        lines = [line for line in source.splitlines() if line.startswith(name + " = ")]
        if len(lines) != 1:
            raise ValueError("Missing test seam for " + name)
        source = source.replace(lines[0], f"{name} = {command!r}")
    return (json.dumps({**expected, "runner": source}) + "\n").encode()
