#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
IMAGE_NAME="vellum-wasm-builder:latest"

echo "[vellum] Building Docker image ${IMAGE_NAME}..."
docker build -f "${ROOT_DIR}/docker/Dockerfile.wasm" -t "${IMAGE_NAME}" "${ROOT_DIR}"

echo "[vellum] Running unified WASM build inside Docker (output to SSD workspace)..."
docker run --rm \
  -v "${ROOT_DIR}:/workspace" \
  -w /workspace \
  "${IMAGE_NAME}"
