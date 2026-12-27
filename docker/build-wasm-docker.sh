#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TOOLCHAIN_FILE="${ROOT_DIR}/native/wasm-toolchain.json"
DOCKER_BIN="${VELLUM_DOCKER_BIN:-docker}"
CACHE_VOLUME="${VELLUM_WASM_CACHE_VOLUME:-vellum-wasm-cache}"
OUT_DIR="${VELLUM_WASM_OUT_DIR:-${ROOT_DIR}/packages/core/assets/wasm}"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --out-dir)
      if [ "$#" -lt 2 ]; then
        echo "[vellum] Error: --out-dir requires a path." >&2
        exit 2
      fi
      OUT_DIR="$2"
      shift 2
      ;;
    --cache-volume)
      if [ "$#" -lt 2 ]; then
        echo "[vellum] Error: --cache-volume requires a name." >&2
        exit 2
      fi
      CACHE_VOLUME="$2"
      shift 2
      ;;
    -h|--help)
      echo "Usage: bash docker/build-wasm-docker.sh [--out-dir <path>] [--cache-volume <name>]"
      echo "Builds dual-WASM artifacts in a run-isolated Docker image/container without mutating shared tags."
      exit 0
      ;;
    *)
      echo "[vellum] Error: unknown option: $1" >&2
      exit 2
      ;;
  esac
done

if [ ! -f "${TOOLCHAIN_FILE}" ]; then
  echo "[vellum] Error: toolchain manifest not found at ${TOOLCHAIN_FILE}" >&2
  exit 1
fi

read_toolchain_field() {
  local field="$1"
  node -e '
    const fs = require("node:fs");
    const data = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const value = data[process.argv[2]];
    if (typeof value !== "string" || !value.trim()) process.exit(1);
    process.stdout.write(value.trim());
  ' "${TOOLCHAIN_FILE}" "${field}"
}

EMSDK_VERSION="$(read_toolchain_field emscriptenVersion)"
RUST_VERSION="$(read_toolchain_field rustVersion)"
RUST_TARGET="$(read_toolchain_field rustTarget)"

RAW_RUN_ID="${VELLUM_DOCKER_RUN_ID:-$(date -u +%Y%m%dT%H%M%SZ)-$$-${RANDOM:-0}}"
RUN_ID="$(printf '%s' "${RAW_RUN_ID}" | tr -c 'A-Za-z0-9_.-' '-' | sed 's/^-*//;s/-*$//')"
if [ -z "${RUN_ID}" ]; then
  RUN_ID="run-$$"
fi

IMAGE_TAG="vellum-wasm-builder:run-${RUN_ID}"
CONTAINER_NAME="vellum-wasm-build-${RUN_ID}"
CONTAINER_OUT_DIR="/workspace/.run-out/${RUN_ID}"
TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/vellum-wasm-docker-${RUN_ID}.XXXXXX")"
IID_FILE="${TMP_DIR}/image.iid"
STAGE_DIR="${TMP_DIR}/stage"
CID=""
IMAGE_BUILT=0
CLEANED=0

cleanup() {
  local status=$?
  if [ "${CLEANED}" -eq 1 ]; then
    return
  fi
  CLEANED=1
  if [ -n "${CID}" ]; then
    "${DOCKER_BIN}" rm -f "${CID}" >/dev/null 2>&1 || true
  fi
  if [ "${IMAGE_BUILT}" -eq 1 ] && [ "${VELLUM_KEEP_DOCKER_IMAGE:-0}" != "1" ]; then
    "${DOCKER_BIN}" rmi "${IMAGE_TAG}" >/dev/null 2>&1 || true
  fi
  rm -rf "${TMP_DIR}" >/dev/null 2>&1 || true
  exit "${status}"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

mkdir -p "${STAGE_DIR}"

echo "[vellum] Building run-isolated Docker image ${IMAGE_TAG} (Rust ${RUST_VERSION}, Emscripten ${EMSDK_VERSION})..."
"${DOCKER_BIN}" build \
  -f "${ROOT_DIR}/docker/Dockerfile.wasm" \
  --build-arg "EMSDK_VERSION=${EMSDK_VERSION}" \
  --build-arg "RUST_VERSION=${RUST_VERSION}" \
  --build-arg "RUST_TARGET=${RUST_TARGET}" \
  --iidfile "${IID_FILE}" \
  -t "${IMAGE_TAG}" \
  "${ROOT_DIR}"
IMAGE_BUILT=1

IMAGE_REF="${IMAGE_TAG}"
if [ -s "${IID_FILE}" ]; then
  IMAGE_REF="$(tr -d '[:space:]' < "${IID_FILE}")"
fi

echo "[vellum] Creating run-isolated container ${CONTAINER_NAME} from ${IMAGE_REF}..."
CID="$("${DOCKER_BIN}" create \
  --name "${CONTAINER_NAME}" \
  -e "VELLUM_EXPECTED_EMSDK=${EMSDK_VERSION}" \
  -e "VELLUM_EXPECTED_RUST=${RUST_VERSION}" \
  -e "VELLUM_RUST_TARGET=${RUST_TARGET}" \
  -e "VELLUM_WASM_OUT_DIR=${CONTAINER_OUT_DIR}" \
  -v "${CACHE_VOLUME}:/workspace/.cache" \
  -w /workspace \
  "${IMAGE_REF}" \
  bash native/build-wasm.sh)"

echo "[vellum] Copying workspace sources into container ${CONTAINER_NAME}..."
for item in Cargo.toml Cargo.lock .cargo crates native; do
  "${DOCKER_BIN}" cp "${ROOT_DIR}/${item}" "${CID}:/workspace/${item}"
done

echo "[vellum] Running dual-WASM build inside Docker (run ${RUN_ID})..."
"${DOCKER_BIN}" start -a "${CID}"

echo "[vellum] Staging built WASM artifacts for run ${RUN_ID}..."
"${DOCKER_BIN}" cp "${CID}:${CONTAINER_OUT_DIR}/." "${STAGE_DIR}/"

mkdir -p "${OUT_DIR}"
if [ -n "$(ls -A "${STAGE_DIR}" 2>/dev/null || true)" ]; then
  for artifact in "${STAGE_DIR}"/*; do
    base="$(basename "${artifact}")"
    tmp_target="${OUT_DIR}/.${base}.${RUN_ID}.tmp"
    cp -f "${artifact}" "${tmp_target}"
    mv -f "${tmp_target}" "${OUT_DIR}/${base}"
  done
else
  echo "[vellum] Error: Docker build produced no artifacts in ${CONTAINER_OUT_DIR}" >&2
  exit 1
fi

echo "[vellum] Done (run ${RUN_ID}): ${OUT_DIR}"
