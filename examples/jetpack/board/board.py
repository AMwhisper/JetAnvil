"""Print the board model and BSP without changing the device."""
from pathlib import Path

for file in ("/proc/device-tree/model", "/etc/nv_tegra_release"):
    path = Path(file)
    print(path.read_text().rstrip("\0\n") if path.is_file() else f"{file} unavailable")
