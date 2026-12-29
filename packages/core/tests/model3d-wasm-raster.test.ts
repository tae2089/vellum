import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type Mesh3d, Model3dDocumentAdapter } from "../src/adapters/model3d-adapter.js";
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

  it("renders end-to-end via Model3dDocumentAdapter({ preferWorker: true }) with rotation, clip, fallback, and dispose", async () => {
    const adapter = new Model3dDocumentAdapter({
      preferWorker: true,
      renderBudget: { maxFaces: 50_000, maxPixelSteps: 12_000_000 },
    });
    const objBytes = new TextEncoder().encode(
      [
        "v -1 -1 -1",
        "v 1 -1 -1",
        "v 1 1 -1",
        "v -1 1 -1",
        "v -1 -1 1",
        "v 1 -1 1",
        "v 1 1 1",
        "v -1 1 1",
        "f 1 2 3 4",
        "f 5 6 7 8",
      ].join("\n"),
    );
    const info = await adapter.load(
      { bytes: objBytes, fileName: "worker-box.obj", mimeType: "model/obj" },
      {},
    );
    expect(info.pageCount).toBe(1);

    const ops: string[] = [];
    const putImageData = vi.fn();
    const fillText = vi.fn();
    const canvas = {
      isConnected: true,
      style: { width: "", height: "" },
      width: 0,
      height: 0,
      addEventListener: vi.fn(),
      getContext: () => ({
        save: () => ops.push("save"),
        restore: () => ops.push("restore"),
        translate: () => {},
        rotate: (r: number) => ops.push(`rot:${r.toFixed(3)}`),
        scale: () => {},
        fillRect: () => {},
        strokeRect: () => {},
        beginPath: () => {},
        moveTo: () => {},
        lineTo: () => {},
        stroke: () => {},
        fillText,
        createImageData: (w: number, h: number) => ({
          data: new Uint8ClampedArray(w * h * 4),
          width: w,
          height: h,
        }),
        putImageData,
      }),
    } as unknown as HTMLCanvasElement;

    await adapter.renderPage(0, canvas, { scale: 1, devicePixelRatio: 2, rotation: 90 });
    expect(canvas.width).toBe(960);
    expect(canvas.height).toBe(1280);
    expect(ops).toContain(`rot:${(Math.PI / 2).toFixed(3)}`);
    expect(putImageData).toHaveBeenCalledTimes(1);
    const stats = adapter.getLastRenderStats();
    expect(stats?.rasterWidth).toBe(1280);
    expect(stats?.rasterHeight).toBe(960);
    expect(stats?.simplified).toBe(false);
    expect(stats?.facesProcessed).toBe(4);

    // Budget fallback via Worker returns simplified wireframe notice
    const limited = new Model3dDocumentAdapter({
      preferWorker: true,
      renderBudget: { maxFaces: 1, maxPixelSteps: 12_000_000 },
    });
    await limited.load({ bytes: objBytes, fileName: "limited.obj", mimeType: "model/obj" }, {});
    await limited.renderPage(0, canvas, { scale: 1, devicePixelRatio: 1 });
    expect(limited.getLastRenderStats()?.simplified).toBe(true);
    expect(limited.getLastRenderStats()?.fallbackReason).toBe("faces");
    expect(fillText).toHaveBeenCalled();

    // Rapid orbit + clip changes coalesce without throwing
    for (let i = 0; i < 6; i++) {
      adapter.setOrbit(0.2 + i * 0.1, 0.3, 1.0);
    }
    adapter.setClipPlane({ axis: "y", position: 0, keepSide: "positive" });
    adapter.dispose();
    limited.dispose();
    expect(adapter.getClipPlane()).toBeNull();
  });
});
