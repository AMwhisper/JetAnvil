"""Collect only the staged source tree. Keep output separate from the inputs."""

import os
from pathlib import Path
from zipfile import ZipFile

with ZipFile(Path(os.environ["JETANVIL_OUTPUT_DIR"]) / "sources.zip", "x") as archive:
    for path in sorted(Path("src").rglob("*")):
        if path.is_file():
            archive.write(path)
