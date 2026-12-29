import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Mesh3d } from "../src/adapters/model3d-adapter.js";
import { clipMeshByPlane } from "../src/adapters/model3d-gltf.js";
import { renderMeshZBuffer } from "../src/adapters/model3d-raster.js";
import {
  freeModel3dInWasm,
  type Model3dWasmExports,
  packMesh3dBuffers,
  renderModel3dRgbaWithWasm,
  setModel3dWasmModule,
  uploadModel3dBuffersToWasm,
} from "../src/worker/model3d-wasm-bridge.js";
import {
  disposeModel3dOffThread,
  renderModel3dOffThread,
  uploadModel3dOffThread,
} from "../src/worker/model3d-worker-client.js";
import { loadRealVellumCoreWasm } from "./xlsx-wasm-parity/load-wasm.js";

function makeCubeMesh(withColors: boolean): Mesh3d {
  const vertices = [
    [-1, -1, -1] as const,
    [1, -1, -1] as const,
    [1, 1, -1] as const,
    [-1, 1, -1] as const,
    [-1, -1, 1] as const,
    [1, -1, 1] as const,
    [1, 1, 1] as const,
    [-1, 1, 1] as const,
  ];
  const faces = [
    [0, 1, 2] as const,
    [0, 2, 3] as const,
    [4, 6, 5] as const,
    [4, 7, 6] as const,
    [0, 4, 5] as const,
    [0, 5, 1] as const,
    [2, 6, 7] as const,
    [2, 7, 3] as const,
    [0, 3, 7] as const,
    [0, 7, 4] as const,
    [1, 5, 6] as const,
    [1, 6, 2] as const,
  ];
  const faceColors = withColors
    ? faces.map((_, i) =>
        i < 4
          ? ([255, 40, 40] as const)
          : i < 8
            ? ([40, 220, 90] as const)
            : ([40, 120, 255] as const),
      )
    : undefined;
  return {
    vertices,
    faces,
    center: [0, 0, 0],
    radius: Math.sqrt(3),
    ...(faceColors ? { faceColors } : {}),
  };
}

function renderTsPixels(
  mesh: Mesh3d,
  rw: number,
  rh: number,
  yaw: number,
  pitch: number,
  zoom: number,
  clip?: Parameters<typeof clipMeshByPlane>[1] | null,
) {
  let captured: Uint8ClampedArray | null = null;
  const ctx = {
    save: vi.fn(),
    restore: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    fillText: vi.fn(),
    createImageData: (w: number, h: number) => ({
      data: new Uint8ClampedArray(w * h * 4),
      width: w,
      height: h,
    }),
    putImageData: (img: { data: Uint8ClampedArray }) => {
      captured = new Uint8ClampedArray(img.data);
    },
  } as unknown as CanvasRenderingContext2D;
  const active = clip ? clipMeshByPlane(mesh, clip) : mesh;
  const stats = renderMeshZBuffer(ctx, active, rw, rh, yaw, pitch, zoom, {
    rasterWidth: rw,
    rasterHeight: rh,
    budget: { maxFaces: 50_000, maxPixelSteps: 12_000_000, maxFrameMs: 10_000 },
  });
  return { stats, pixels: captured as Uint8ClampedArray | null };
}

function maxChannelDiff(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let max = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > max) max = d;
  }
  return max;
}

describe("3D WASM rasterizer FFI & Worker bridge (#3935)", () => {
  let wasm: Model3dWasmExports;

  beforeAll(async () => {
    wasm = (await loadRealVellumCoreWasm()) as unknown as Model3dWasmExports;
    setModel3dWasmModule(wasm);
  });

  afterAll(() => {
    setModel3dWasmModule(null);
  });

  it("matches TS renderMeshZBuffer pixels and stats with default colors, faceColors, and clip planes", () => {
    for (const withColors of [false, true]) {
      const mesh = makeCubeMesh(withColors);
      const handle = uploadModel3dBuffersToWasm(packMesh3dBuffers(mesh), wasm);
      expect(handle).toBeGreaterThan(0);
      try {
        for (const clip of [
          null,
          { axis: "x" as const, position: 0.0, keepSide: "positive" as const },
          { axis: "y" as const, position: 0.2, keepSide: "negative" as const },
          { axis: "z" as const, position: -0.1, keepSide: "positive" as const },
        ]) {
          const ts = renderTsPixels(mesh, 120, 90, 0.55, 0.42, 1.0, clip);
          const rs = renderModel3dRgbaWithWasm(
            {
              handle,
              rasterWidth: 120,
              rasterHeight: 90,
              yaw: 0.55,
              pitch: 0.42,
              zoom: 1.0,
              clipPlane: clip,
              maxFaces: 50_000,
              maxPixelSteps: 12_000_000,
            },
            wasm,
          );
          expect(rs).not.toBeNull();
          expect(rs?.simplified).toBe(false);
          expect(rs?.facesProcessed).toBe(ts.stats.facesProcessed);
          expect(rs?.pixelSteps).toBe(ts.stats.pixelSteps);
          expect(rs?.pixels).not.toBeNull();
          expect(ts.pixels).not.toBeNull();
          if (rs?.pixels && ts.pixels) {
            expect(maxChannelDiff(rs.pixels, ts.pixels)).toBeLessThanOrEqual(1);
          }
        }
      } finally {
        expect(freeModel3dInWasm(handle, wasm)).toBe(true);
      }
    }
  });

  it("reports faces and pixel_steps budget fallbacks across the C ABI", () => {
    const mesh = makeCubeMesh(false);
    const handle = uploadModel3dBuffersToWasm(packMesh3dBuffers(mesh), wasm);
    expect(handle).toBeGreaterThan(0);
    try {
      const faceRes = renderModel3dRgbaWithWasm(
        {
          handle,
          rasterWidth: 160,
          rasterHeight: 120,
          yaw: 0.4,
          pitch: 0.3,
          zoom: 1,
          maxFaces: 2,
          maxPixelSteps: 12_000_000,
        },
        wasm,
      );
      expect(faceRes?.simplified).toBe(true);
      expect(faceRes?.fallbackReason).toBe("faces");
      expect(faceRes?.pixels).toBeNull();

      const stepRes = renderModel3dRgbaWithWasm(
        {
          handle,
          rasterWidth: 320,
          rasterHeight: 240,
          yaw: 0.4,
          pitch: 0.3,
          zoom: 1,
          maxFaces: 50_000,
          maxPixelSteps: 100,
        },
        wasm,
      );
      expect(stepRes?.simplified).toBe(true);
      expect(stepRes?.fallbackReason).toBe("pixel_steps");
      expect(stepRes?.pixels).toBeNull();
    } finally {
      expect(freeModel3dInWasm(handle, wasm)).toBe(true);
    }
  });

  it("round-trips upload, render, and dispose through the Office Worker", async () => {
    const mesh = makeCubeMesh(true);
    const handle = await uploadModel3dOffThread(packMesh3dBuffers(mesh));
    expect(handle).toBeGreaterThan(0);
    try {
      const rendered = await renderModel3dOffThread({
        handle,
        rasterWidth: 80,
        rasterHeight: 60,
        yaw: 0.55,
        pitch: 0.42,
        zoom: 1.0,
        maxFaces: 50_000,
        maxPixelSteps: 12_000_000,
      });
      expect(rendered?.simplified).toBe(false);
      expect(rendered?.pixels?.byteLength).toBe(80 * 60 * 4);
      expect(rendered?.facesProcessed).toBe(12);
    } finally {
      expect(await disposeModel3dOffThread(handle)).toBe(true);
    }
  });
});
