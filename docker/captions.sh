#!/bin/bash
# Starts the speech-to-text server for captions. The first start downloads the models (190 MB).
set -euo pipefail

fetch() { # file, sha256, address
  if ! echo "$2  /models/$1" | sha256sum --check --status 2>/dev/null; then
    echo "[captions] Downloading $1"
    curl -fsSL --retry 5 --retry-all-errors -o "/models/$1.part" "$3"
    echo "$2  /models/$1.part" | sha256sum --check --status
    mv "/models/$1.part" "/models/$1"
  fi
}
fetch ggml-small-q5_1.bin ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb \
  https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin
fetch ggml-silero-v5.1.2.bin 29940d98d42b91fbd05ce489f3ecf7c72f0a42f027e4875919a28fb4c04ea2cf \
  https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v5.1.2.bin

# --vad skips silence and noise; without it the model invents words for them.
exec whisper-server -m /models/ggml-small-q5_1.bin --vad -vm /models/ggml-silero-v5.1.2.bin -sns \
  --language auto --convert --threads 4 --host 0.0.0.0 --port 8080
