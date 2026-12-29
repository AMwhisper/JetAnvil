"""Print the release location and available disk space."""
from pathlib import Path
from shutil import disk_usage

print(Path.cwd(), "has", disk_usage(".").free // (1024 * 1024), "MiB free")
