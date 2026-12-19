#!/usr/bin/env bash
# Test preparation only. Keep the toolchain, synthetic sample and model outside the app.
set -euo pipefail
root=$(realpath -m "${1:?Supply an unused directory outside the checkout}")
repo=$(git rev-parse --show-toplevel)
[[ "$root" != "$repo"/* && ! -e "$root" ]] || {
  echo "Choose a new directory outside the repository" >&2
  exit 1
}
for tool in cmake open_jtalk ffmpeg ffprobe curl sha256sum; do
  command -v "$tool" >/dev/null
done
mkdir -p "$root"
cd "$root"
fetch() {
  curl --proto '=https' --proto-redir '=https' --retry 3 -fsSL "$1" -o "$2"
  echo "$3  $2" | sha256sum -c -
}

fetch https://codeload.github.com/ggml-org/whisper.cpp/tar.gz/refs/tags/v1.9.6 whisper.tar.gz \
  7ab15dc88022d2425ad94dcffd8abbf1b6d7018089b4e48d6b40780738e0b445
# The multilingual model matches the tiny checksum in whisper.cpp v1.9.6's models/README.md.
fetch https://github.com/Yumi-Lab/whisper-models/releases/download/v1/ggml-tiny.bin tiny.bin \
  be07e048e1e599ad46341c8d2a135645097a538221678b7acdd1b1919c6e1b21
# HTS Voice "Mei", MMDAgent Project Team, Nagoya Institute of Technology (CC BY 3.0).
fetch https://raw.githubusercontent.com/r9y9/pyopenjtalk/0f0fc44e782a8134cd9a51d80b57b48a7c95bb80/pyopenjtalk/htsvoice/mei_normal.htsvoice mei.htsvoice \
  f3be49a6838904a6c218790b64e07c3e83c1886e995dca284b413caab19184de

echo 'こんにちは。明日の天気を教えてください。' |
  open_jtalk -x "${OPEN_JTALK_DICT:-/var/lib/mecab/dic/open-jtalk/naist-jdic}" \
    -m mei.htsvoice -ow source.wav
ffmpeg -loglevel error -i source.wav -ar 16000 -ac 1 -c:a pcm_s16le -bitexact sample.wav

tar xzf whisper.tar.gz
cmake -S whisper.cpp-1.9.6 -B build -DCMAKE_BUILD_TYPE=Release \
  -DBUILD_SHARED_LIBS=OFF -DWHISPER_BUILD_TESTS=OFF -DGGML_NATIVE=OFF
cmake --build build --target whisper-cli --parallel 2
test -x build/bin/whisper-cli
