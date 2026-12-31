#!/usr/bin/env bash
# Install desktop VS Code on a test machine. Usage: install-vscode.sh <version or latest>
set -euo pipefail
version=$1
api=https://update.code.visualstudio.com/api
if [ "$version" = latest ]; then
  version=$(curl -fsSL "$api/releases/stable" | jq -r '.[0]')
fi
info=$(curl -fsSL "$api/versions/$version/linux-deb-x64/stable")
folder=$(mktemp -d)
trap 'rm -rf "$folder"' EXIT
curl -fsSL -o "$folder/code.deb" "$(jq -r .url <<< "$info")"
echo "$(jq -r .sha256hash <<< "$info")  $folder/code.deb" | sha256sum --check --quiet
# The package installer drops its privileges and still has to read the file.
chmod 755 "$folder"
sudo apt-get install -qy --no-install-recommends "$folder/code.deb"
code --version
