#!/bin/sh
# Builds docs/barva.wasm from the Blood sources in engine/.
set -eu
cd "$(dirname "$0")/engine"
export PATH="${BLOOD_HOME:-$HOME/.blood}/bin:$PATH"
if [ -z "${BLOOD_WASM_LD:-}" ] && ! command -v wasm-ld >/dev/null 2>&1; then
  found=$(ls "$HOME"/.rustup/toolchains/*/lib/rustlib/*/bin/gcc-ld/wasm-ld 2>/dev/null | head -1)
  [ -n "$found" ] && export BLOOD_WASM_LD="$found"
fi
blood build barva --release --emit cdylib --target wasm32-unknown-unknown -o ../docs/barva.wasm
