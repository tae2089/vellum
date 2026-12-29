#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TOOLCHAIN_FILE="${ROOT_DIR}/native/wasm-toolchain.json"
CACHE_DIR="${ROOT_DIR}/.cache"
PDFIUM_TAG="chromium/8230"
PDFIUM_VERSION="162.0.8230.0"
PDFIUM_SHA256="d745eed8ab8e8c966936a92f63c7f575d60e291abb52291ebbee6c860c465560"
RUST_TARGET="${VELLUM_RUST_TARGET:-wasm32-unknown-emscripten}"
EXPECTED_RUST="${VELLUM_EXPECTED_RUST:-}"
EXPECTED_EMSDK="${VELLUM_EXPECTED_EMSDK:-}"
OUT_DIR="${VELLUM_WASM_OUT_DIR:-${ROOT_DIR}/packages/core/assets/wasm}"

if [ -f "${TOOLCHAIN_FILE}" ] && command -v node >/dev/null 2>&1; then
  TOOLCHAIN_VARS="$(node -e '
    const fs = require("node:fs");
    const cfg = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    console.log([
      cfg.rustVersion,
      cfg.rustTarget,
      cfg.emscriptenVersion,
      cfg.pdfium.tag,
      cfg.pdfium.version,
      cfg.pdfium.sha256,
    ].join("\n"));
  ' "${TOOLCHAIN_FILE}")"
  TC_RUST="$(printf '%s\n' "${TOOLCHAIN_VARS}" | sed -n '1p')"
  TC_TARGET="$(printf '%s\n' "${TOOLCHAIN_VARS}" | sed -n '2p')"
  TC_EMSDK="$(printf '%s\n' "${TOOLCHAIN_VARS}" | sed -n '3p')"
  TC_PDFIUM_TAG="$(printf '%s\n' "${TOOLCHAIN_VARS}" | sed -n '4p')"
  TC_PDFIUM_VER="$(printf '%s\n' "${TOOLCHAIN_VARS}" | sed -n '5p')"
  TC_PDFIUM_SHA="$(printf '%s\n' "${TOOLCHAIN_VARS}" | sed -n '6p')"

  if [ "${TC_PDFIUM_TAG}" != "${PDFIUM_TAG}" ] || [ "${TC_PDFIUM_VER}" != "${PDFIUM_VERSION}" ] || [ "${TC_PDFIUM_SHA}" != "${PDFIUM_SHA256}" ]; then
    echo "[vellum] Error: PDFium pin mismatch between native/build-wasm.sh and native/wasm-toolchain.json." >&2
    exit 1
  fi
  EXPECTED_RUST="${EXPECTED_RUST:-${TC_RUST}}"
  EXPECTED_EMSDK="${EXPECTED_EMSDK:-${TC_EMSDK}}"
  RUST_TARGET="${VELLUM_RUST_TARGET:-${TC_TARGET}}"
fi

PDFIUM_DIR="${CACHE_DIR}/pdfium-wasm-${PDFIUM_TAG//\//-}"
mkdir -p "${PDFIUM_DIR}" "${OUT_DIR}"

if ! command -v emcc >/dev/null 2>&1; then
  echo "[vellum] Error: emcc not found. Install emsdk or run: pnpm build:wasm:docker" >&2
  exit 1
fi

if [ "${VELLUM_ALLOW_TOOLCHAIN_MISMATCH:-0}" != "1" ]; then
  if [ -n "${EXPECTED_RUST}" ]; then
    ACTUAL_RUST="$(rustc --version | awk '{print $2}')"
    if [ "${ACTUAL_RUST}" != "${EXPECTED_RUST}" ]; then
      echo "[vellum] Error: rustc version mismatch (expected ${EXPECTED_RUST}, got ${ACTUAL_RUST})." >&2
      exit 1
    fi
  fi
  if [ -n "${EXPECTED_EMSDK}" ]; then
    ACTUAL_EMSDK="$(emcc --version | head -n 1 | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -n 1 || true)"
    if [ "${ACTUAL_EMSDK}" != "${EXPECTED_EMSDK}" ]; then
      echo "[vellum] Error: emcc version mismatch (expected ${EXPECTED_EMSDK}, got ${ACTUAL_EMSDK:-unknown})." >&2
      exit 1
    fi
  fi
fi

if ! rustup target list --installed | grep -q "${RUST_TARGET}"; then
  echo "[vellum] Installing Rust target ${RUST_TARGET}..."
  rustup target add "${RUST_TARGET}"
fi

verify_sha256() {
  local file="$1"
  local expected="$2"
  local actual=""
  if command -v sha256sum >/dev/null 2>&1; then
    actual="$(sha256sum "${file}" | awk '{print $1}')"
  elif command -v shasum >/dev/null 2>&1; then
    actual="$(shasum -a 256 "${file}" | awk '{print $1}')"
  else
    echo "[vellum] Error: neither sha256sum nor shasum found to verify PDFium integrity." >&2
    exit 1
  fi
  if [ "${actual}" != "${expected}" ]; then
    echo "[vellum] Error: PDFium archive SHA-256 mismatch (expected ${expected}, got ${actual})." >&2
    exit 1
  fi
}

if [ ! -f "${PDFIUM_DIR}/lib/pdfium.wasm" ] || [ "$(cat "${PDFIUM_DIR}/.sha256" 2>/dev/null || true)" != "${PDFIUM_SHA256}" ]; then
  echo "[vellum] Downloading pinned PDFium ${PDFIUM_VERSION} (${PDFIUM_TAG})..."
  TMP_TGZ="$(mktemp "${CACHE_DIR}/pdfium-wasm.XXXXXX.tgz")"
  trap 'rm -f "${TMP_TGZ}"' EXIT
  curl -fsSL "https://github.com/bblanchon/pdfium-binaries/releases/download/${PDFIUM_TAG}/pdfium-wasm.tgz" \
    -o "${TMP_TGZ}"
  verify_sha256 "${TMP_TGZ}" "${PDFIUM_SHA256}"
  rm -rf "${PDFIUM_DIR}"
  mkdir -p "${PDFIUM_DIR}"
  tar -xzf "${TMP_TGZ}" -C "${PDFIUM_DIR}"
  printf '%s\n' "${PDFIUM_SHA256}" > "${PDFIUM_DIR}/.sha256"
  rm -f "${TMP_TGZ}"
  trap - EXIT
fi

echo "[vellum] Copying pinned PDFium WASM ${PDFIUM_TAG} (pdfium.js + pdfium.wasm) into ${OUT_DIR}..."
cp "${PDFIUM_DIR}/lib/pdfium.js" "${OUT_DIR}/pdfium.js"
cp "${PDFIUM_DIR}/lib/pdfium.wasm" "${OUT_DIR}/pdfium.wasm"
echo "[vellum] Generating Strict-CSP ES module wrapper (pdfium.mjs)..."
{
  printf 'export default function createPdfiumModule(config) {\n  var Module = config || {};\n'
  cat "${PDFIUM_DIR}/lib/pdfium.js"
  printf '\n  return Module;\n}\n'
} > "${OUT_DIR}/pdfium.mjs"

echo "[vellum] Building Rust staticlib (vellum-wasm) for ${RUST_TARGET} with --locked..."
cd "${ROOT_DIR}"
cargo build --release --locked --target "${RUST_TARGET}" -p vellum-wasm

TARGET_DIR="${CARGO_TARGET_DIR:-${ROOT_DIR}/.cache/cargo-target}"
RUST_LIB="${TARGET_DIR}/${RUST_TARGET}/release/libvellum_wasm.a"

echo "[vellum] Linking Rust core WASM module (vellum_core.mjs + vellum_core.wasm)..."
emcc -O2 \
  -sMODULARIZE=1 \
  -sEXPORT_ES6=1 \
  -sALLOW_MEMORY_GROWTH=1 \
  -sSTACK_SIZE=1048576 \
  -sMALLOC=emmalloc \
  -sINITIAL_MEMORY=16777216 \
  -sMAXIMUM_MEMORY=536870912 \
  -sEXPORTED_FUNCTIONS='["_malloc","_free","_vellum_rs_version","_vellum_rs_free_string","_vellum_rs_free_bytes","_vellum_rs_store_create","_vellum_rs_store_destroy","_vellum_rs_store_append_pages","_vellum_rs_store_add_json","_vellum_rs_store_remove","_vellum_rs_store_update_json","_vellum_rs_store_clear","_vellum_rs_store_remap_delete_page","_vellum_rs_store_remap_move_page","_vellum_rs_store_remap_rotate_page","_vellum_rs_store_undo","_vellum_rs_store_redo","_vellum_rs_store_can_undo","_vellum_rs_store_can_redo","_vellum_rs_store_import_xfdf","_vellum_rs_store_import_xfdf_with_page_size","_vellum_rs_store_import_xfdf_with_page_sizes","_vellum_rs_store_export_json","_vellum_rs_store_export_xfdf","_vellum_rs_store_export_xfdf_with_page_sizes","_vellum_rs_index_create","_vellum_rs_index_destroy","_vellum_rs_index_clear","_vellum_rs_index_set_page","_vellum_rs_index_search_json","_vellum_rs_parse_xlsx_workbook_bin","_vellum_rs_parse_pptx_archive_bin","_vellum_rs_parse_docx_archive_bin","_vellum_rs_encrypt_rc4","_vellum_rs_encrypt_aes_cbc","_vellum_rs_diff_rgba_json","_vellum_rs_diff_rgba_heatmap","_vellum_rs_diff_text_lines_json","_vellum_rs_decode_tiff_page_json","_vellum_rs_decode_tiff_page_rgba","_vellum_rs_apply_dicom_lut16_rgba","_vellum_rs_parse_dxf_stream_json","_vellum_rs_inflate_raw","_vellum_rs_inflate_zlib","_vellum_rs_analyze_pdf_gc_json","_vellum_rs_bilinear_downsample","_vellum_rs_unfilter_png_rows","_vellum_rs_decode_dicom_rle_frame","_vellum_rs_compute_hash_2b","_vellum_rs_decode_tiff_lzw","_vellum_rs_decode_tiff_ccitt","_vellum_rs_verify_pdf_signatures","_vellum_rs_verify_pdf_signatures_with_options","_vellum_rs_validate_pdf_compliance","_vellum_rs_redact_content_stream","_vellum_rs_redact_type3_pages_batch","_vellum_rs_scrub_pages_tree_resources","_vellum_rs_scrub_and_verify_redacted_pdf","_vellum_rs_encode_jpeg","_vellum_rs_model3d_upload","_vellum_rs_model3d_free","_vellum_rs_model3d_render_rgba","_vellum_rs_model3d_parse_handle","_vellum_rs_model3d_free_frame","_vellum_rs_model3d_stl_begin","_vellum_rs_model3d_stl_push_chunk","_vellum_rs_model3d_stl_finish","_vellum_rs_model3d_stl_abort"]' \
  -sEXPORTED_RUNTIME_METHODS='["UTF8ToString","stringToUTF8","HEAPU8"]' \
  -Wl,--whole-archive "${RUST_LIB}" -Wl,--no-whole-archive \
  -o "${OUT_DIR}/vellum_core.mjs"

echo "[vellum] Built Dual-WASM engine artifacts in ${OUT_DIR}"
