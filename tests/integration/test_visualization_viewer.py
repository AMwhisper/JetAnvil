"""Exercise the shipped viewer without installing a browser or any npm dependencies."""
from pathlib import Path
import shutil
import subprocess

import pytest


@pytest.mark.parametrize("script", ["visualization_viewer.cjs", "visualization_parameters.cjs"])
def test_viewer_lifecycle(script):
    node = shutil.which("node")
    if not node or int(subprocess.check_output([node, "-p", "process.versions.node.split('.')[0]"])) < 24:
        pytest.skip("The visualization viewer test requires Node.js 24+")
    subprocess.run([node, Path(__file__).with_name(script)], check=True, timeout=15)
