"""Exercise the shipped viewer without installing a browser or any npm dependencies."""
from pathlib import Path
import shutil
import subprocess

import pytest


def test_viewer_frame_lifecycle():
    node = shutil.which("node")
    if not node or int(subprocess.check_output([node, "-p", "process.versions.node.split('.')[0]"])) < 24:
        pytest.skip("The visualization viewer test requires Node.js 24+")
    subprocess.run([node, Path(__file__).with_name("visualization_viewer.cjs")], check=True, timeout=15)
