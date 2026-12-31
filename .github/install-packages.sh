#!/usr/bin/env bash
# Install Ubuntu packages on a GitHub runner. Usage: install-packages.sh <package…>
# Its nearby mirror is sometimes so slow that a job runs out of time. A download can be stopped safely and
# keeps what it has, so give it a limit and continue with the servers of Ubuntu.
set -euo pipefail

download() {
  sudo timeout "$1" apt-get update -q &&
    sudo timeout "$1" apt-get install -qy --no-install-recommends --download-only "${@:2}"
}

if ! download "${MIRROR_SECONDS:-180}" "$@"; then
  echo "::notice::The package mirror did not finish in time. Continuing with the servers of Ubuntu."
  list=/etc/apt/apt-mirrors.txt
  [ ! -e "$list" ] || sudo sed -i '/azure/d' "$list"
  sudo find /etc/apt -name '*.list' -o -name '*.sources' | xargs -r sudo sed -i -E 's#azure\.(archive|ports)\.ubuntu\.com#\1.ubuntu.com#g'
  download 600 "$@"
fi
sudo apt-get install -qy --no-install-recommends "$@"
