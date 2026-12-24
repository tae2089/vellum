#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
IMAGE_NAME="vellum-wasm-builder:latest"
CACHE_VOLUME="vellum-wasm-cache"
OUT_DIR="${ROOT_DIR}/packages/core/assets/wasm"

mkdir -p "${OUT_DIR}"

echo "[vellum] Building Docker image ${IMAGE_NAME} (native arch)..."
docker build -f "${ROOT_DIR}/docker/Dockerfile.wasm" -t "${IMAGE_NAME}" "${ROOT_DIR}"

echo "[vellum] Creating build container with cache volume ${CACHE_VOLUME}..."
CID="$(docker create -v "${CACHE_VOLUME}:/workspace/.cache" -w /workspace "${IMAGE_NAME}" bash native/build-wasm.sh)"
trap 'docker rm -f "${CID}" >/dev/null 2>&1 || true' EXIT

echo "[vellum] Copying workspace sources into container..."
for item in Cargo.toml Cargo.lock .cargo crates native; do
  docker cp "${ROOT_DIR}/${item}" "${CID}:/workspace/${item}"
done

echo "[vellum] Running dual-WASM build inside Docker..."
docker start -a "${CID}"

echo "[vellum] Copying built WASM artifacts to ${OUT_DIR}..."
docker cp "${CID}:/workspace/packages/core/assets/wasm/." "${OUT_DIR}/"
echo "[vellum] Done: $(ls -lh "${OUT_DIR}")"
