#!/usr/bin/env bash
# Development tools only. Never install a plugin, modify a user profile or run package hooks.
set -euo pipefail
[[ $(uname -sm) == "Linux x86_64" ]] || { echo "Use Linux x64 for the pinned verifier images" >&2; exit 1; }
root=$(realpath -m "$TH2_PROOF_HOME")
repo=$(git rev-parse --show-toplevel)
[[ "$root" != "$repo"/* && ! -e "$root" ]] || {
  echo "Choose an unused TH2_PROOF_HOME outside the checkout" >&2; exit 1;
}
mkdir -p "$root"
cd "$root"
fetch() {
  local url=$1 hash=$2
  curl --proto '=https' --proto-redir '=https' -fsSL --retry 3 "$url" -o download
  echo "$hash  download" | sha256sum -c -
}
base=https://github.com/githubnext/pdd-kit/releases/download
fetch "$base/0.0.12/pdd-kit-0.0.12-linux-x64.tar.gz" 41c1f6090d78f1d5bedfd16dbb77da54db6d4ee0b211837e6aeea3ba0e04fb74
tar xzf download
(cd pdd-kit && npm ci --ignore-scripts --omit=dev --no-audit --no-fund)
image() {
  fetch "$base/tools-2026.12.14.1/$1.zip" "$2"
  mkdir -p "$3"
  node pdd-kit/packages/core/scripts/image-unpack.mjs unzip "$root/download" "$root/$3"
}
image tla2tools-1.7.4 1590d68abb0859852b0b534274733d30b7833cc966c948005df2b7f1299b38b1 tools/tla2tools/1.7.4
image temurin-jre-21.0.13.1%2B2-linux-x64 89ea41468aff985f4bcbf9763c71b8bedf8526c5b2739738b56c121459e413f5 tools/temurin-jre/21.0.13.1+2
image lean-4.34.0-linux-x64 8a3075c88707951cbcbe35999c37a101b0331a11cca899dfbbdf81b52c37ad7e tools/lean/4.34.0
image lemmascript-0.6.19-linux-x64 f94d4d6f0c12e3c8f6e06b7b60e604531fc358dbb0beeca5745c3c7ad4a5b6b0 tools/lemmascript/0.6.19
image lemmascript-lake-b360450d23a5b82be14dd40a7e6d861cc537b5b0.part1 a767654697af4b79203d76a5b7a0ab62096ef0cc748ae72827d07703c5305776 vendor
fetch https://open-vsx.org/vscode/asset/tlaplus/vscode-ide/2026.12.160236/Microsoft.VisualStudio.Code.WebResources/extension/tools/tla2tools.jar b6cd3c359d6b9f5ee8af6699fb8e0e87606cbbff644954fbe79fd8f4b68da6f7
mv download tla.jar
