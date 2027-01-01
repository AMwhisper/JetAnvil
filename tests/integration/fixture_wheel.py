"""Generate a pure Python fixture wheel without a network, compiler or packaging tools."""

from zipfile import ZipFile


def wheel(home, name="demo_pkg", version="1.0", requires=""):
    store = home / ".jetanvil" / "wheels"
    store.parent.mkdir(mode=0o700, exist_ok=True)
    store.mkdir(mode=0o700, exist_ok=True)
    info = f"{name}-{version}.dist-info/"
    path = store / f"{name}-{version}-py3-none-any.whl"
    metadata = f"Metadata-Version: 2.1\nName: {name}\nVersion: {version}\n"
    metadata += "".join(f"Requires-Dist: {line}\n" for line in requires.splitlines())
    files = {
        name + "/__init__.py": f"version = {version!r}\n",
        info + "METADATA": metadata,
        info + "WHEEL": "Wheel-Version: 1.0\nRoot-Is-Purelib: true\nTag: py3-none-any\n",
    }
    files[info + "RECORD"] = "".join(f"{key},,\n" for key in [*files, info + "RECORD"])
    with ZipFile(path, "w") as bundle:
        for filename, data in files.items():
            bundle.writestr(filename, data)
    return path
