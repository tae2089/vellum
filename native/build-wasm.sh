#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CACHE_DIR="${ROOT_DIR}/.cache"
PDFIUM_DIR="${CACHE_DIR}/pdfium-wasm"
OUT_DIR="${ROOT_DIR}/packages/core/assets/wasm"

mkdir -p "${PDFIUM_DIR}" "${OUT_DIR}"

if ! command -v em++ >/dev/null 2>&1; then
  echo "[vellum] Error: em++ not found. Install emsdk or run: pnpm build:wasm:docker" >&2
  exit 1
fi

if ! rustup target list --installed | grep -q "wasm32-unknown-emscripten"; then
  echo "[vellum] Installing Rust target wasm32-unknown-emscripten..."
  rustup target add wasm32-unknown-emscripten
fi

if [ ! -f "${PDFIUM_DIR}/lib/libpdfium.a" ]; then
  echo "[vellum] Downloading prebuilt PDFium WASM archive into ${PDFIUM_DIR}..."
  curl -fsSL "https://github.com/bblanchon/pdfium-binaries/releases/latest/download/pdfium-wasm.tgz" \
    | tar -xz -C "${PDFIUM_DIR}"
fi

echo "[vellum] Building Rust staticlib (vellum-wasm) for wasm32-unknown-emscripten..."
cd "${ROOT_DIR}"
RUSTFLAGS="-C target-feature=+atomics,+bulk-memory,+mutable-globals" \
  cargo build --release --target wasm32-unknown-emscripten -p vellum-wasm

RUST_LIB="${ROOT_DIR}/.cache/cargo-target/wasm32-unknown-emscripten/release/libvellum_wasm.a"

echo "[vellum] Linking unified PDFium + Rust multi-threaded Emscripten WASM module..."
em++ -O3 \
  -pthread \
  -sSHARED_MEMORY=1 \
  -sPTHREAD_POOL_SIZE=4 \
  -sMODULARIZE=1 \
  -sEXPORT_ES6=1 \
  -sALLOW_MEMORY_GROWTH=1 \
  -sINITIAL_MEMORY=67108864 \
  -sMAXIMUM_MEMORY=1073741824 \
  -sEXPORTED_FUNCTIONS='["_malloc","_free","_vellum_engine_version","_vellum_open_pdf","_vellum_close_pdf","_vellum_get_page_count","_vellum_get_page_size","_vellum_render_page","_vellum_get_outline_json","_vellum_export_xfdf","_vellum_free_buffer"]' \
  -sEXPORTED_RUNTIME_METHODS='["ccall","cwrap","UTF8ToString","stringToUTF8","HEAPU8","HEAPF32"]' \
  -I "${PDFIUM_DIR}/include" \
  "${ROOT_DIR}/native/pdfium_bridge.cpp" \
  "${RUST_LIB}" \
  "${PDFIUM_DIR}/lib/libpdfium.a" \
  -o "${OUT_DIR}/vellum_engine.mjs"

echo "[vellum] Built WASM engine artifacts in ${OUT_DIR}"
