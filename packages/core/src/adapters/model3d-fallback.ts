import type { PackedModel3dBuffers } from "../worker/model3d-wasm-bridge.js";
import type { Mesh3d, Vec3 } from "./model3d-adapter.js";

const MAX_SIMPLIFIED_EDGES = 512;

export type RenderFallbackReason = "faces" | "pixel_steps" | "time";

/** Rotates a 3D point around `center` by yaw (Y-axis) and pitch (X-axis) in radians. */
export function rotatePoint3d(p: Vec3, center: Vec3, yaw: number, pitch: number): Vec3 {
  const x = p[0] - center[0];
  const y = p[1] - center[1];
  const z = p[2] - center[2];
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const x1 = x * cy + z * sy;
  const z1 = -x * sy + z * cy;
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  return [x1, y * cp - z1 * sp, y * sp + z1 * cp];
}

function drawSimplifiedNotice(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  reason: RenderFallbackReason,
): void {
  if (typeof ctx.fillText !== "function") return;
  const label = `Simplified preview — render budget exceeded (${reason})`;
  const padX = 14;
  const boxH = 34;
  const boxW = Math.min(w - 20, Math.max(260, label.length * 8.8 + padX * 2));
  const x = (w - boxW) / 2;
  const y = h - boxH - 14;
  ctx.save?.();
  if (typeof ctx.fillRect === "function") {
    ctx.fillStyle = "rgba(15, 23, 42, 0.92)";
    ctx.fillRect(x, y, boxW, boxH);
  }
  if (typeof ctx.strokeRect === "function") {
    ctx.strokeStyle = "#f59e0b";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x, y, boxW, boxH);
  }
  ctx.fillStyle = "#fde68a";
  ctx.font = "600 14px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label, w / 2, y + boxH / 2);
  ctx.restore?.();
}

function drawBoundingWireframe(
  ctx: CanvasRenderingContext2D,
  mesh: Mesh3d,
  scale: number,
  cx: number,
  cy: number,
  yaw: number,
  pitch: number,
): void {
  const half = mesh.radius / Math.sqrt(3);
  const [mx, my, mz] = mesh.center;
  const corners: Vec3[] = (
    [
      [mx - half, my - half, mz - half],
      [mx + half, my - half, mz - half],
      [mx + half, my + half, mz - half],
      [mx - half, my + half, mz - half],
      [mx - half, my - half, mz + half],
      [mx + half, my - half, mz + half],
      [mx + half, my + half, mz + half],
      [mx - half, my + half, mz + half],
    ] as Vec3[]
  ).map((p) => rotatePoint3d(p, mesh.center, yaw, pitch));
  const edges: Array<readonly [number, number]> = [
    [0, 1],
    [1, 2],
    [2, 3],
    [3, 0],
    [4, 5],
    [5, 6],
    [6, 7],
    [7, 4],
    [0, 4],
    [1, 5],
    [2, 6],
    [3, 7],
  ];
  ctx.strokeStyle = "rgba(148, 163, 184, 0.5)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (const [a, b] of edges) {
    const p0 = corners[a];
    const p1 = corners[b];
    if (!p0 || !p1) continue;
    ctx.moveTo(cx + p0[0] * scale, cy - p0[1] * scale);
    ctx.lineTo(cx + p1[0] * scale, cy - p1[1] * scale);
  }
  ctx.stroke();
}

/**
 * Draws a bounded wireframe + notice fallback when per-frame render budgets are exceeded (#1606).
 */
export function renderSimplifiedFallback(
  ctx: CanvasRenderingContext2D,
  mesh: Mesh3d,
  w: number,
  h: number,
  yaw: number,
  pitch: number,
  zoom: number,
  reason: RenderFallbackReason,
): number {
  if (typeof ctx.fillRect === "function") {
    ctx.fillStyle = "#0f172a";
    ctx.fillRect(0, 0, w, h);
  }
  const scale = (Math.min(w, h) * 0.36 * zoom) / mesh.radius;
  const cx = w / 2;
  const cy = h / 2;
  let sampledFaces = 0;
  if (typeof ctx.beginPath === "function" && typeof ctx.stroke === "function") {
    drawBoundingWireframe(ctx, mesh, scale, cx, cy, yaw, pitch);
    const totalFaces = mesh.faces.length;
    const stride = Math.max(1, Math.ceil(totalFaces / MAX_SIMPLIFIED_EDGES));
    ctx.strokeStyle = "#38bdf8";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i < totalFaces; i += stride) {
      const face = mesh.faces[i];
      if (!face) continue;
      const v0 = mesh.vertices[face[0]];
      const v1 = mesh.vertices[face[1]];
      const v2 = mesh.vertices[face[2]];
      if (!v0 || !v1 || !v2) continue;
      const p0 = rotatePoint3d(v0, mesh.center, yaw, pitch);
      const p1 = rotatePoint3d(v1, mesh.center, yaw, pitch);
      const p2 = rotatePoint3d(v2, mesh.center, yaw, pitch);
      ctx.moveTo(cx + p0[0] * scale, cy - p0[1] * scale);
      ctx.lineTo(cx + p1[0] * scale, cy - p1[1] * scale);
      ctx.lineTo(cx + p2[0] * scale, cy - p2[1] * scale);
      ctx.lineTo(cx + p0[0] * scale, cy - p0[1] * scale);
      sampledFaces += 1;
    }
    ctx.stroke();
  }
  drawSimplifiedNotice(ctx, w, h, reason);
  return sampledFaces;
}

/**
 * Draws the bounded wireframe fallback directly from flat packed typed arrays without
 * materializing boxed `Vec3[]`/`TriFace[]` graphs (#3938).
 */
export function renderSimplifiedFallbackPacked(
  ctx: CanvasRenderingContext2D,
  packed: PackedModel3dBuffers,
  w: number,
  h: number,
  yaw: number,
  pitch: number,
  zoom: number,
  reason: RenderFallbackReason,
): number {
  if (typeof ctx.fillRect === "function") {
    ctx.fillStyle = "#0f172a";
    ctx.fillRect(0, 0, w, h);
  }
  const scale = (Math.min(w, h) * 0.36 * zoom) / packed.radius;
  const cx = w / 2;
  const cy = h / 2;
  let sampledFaces = 0;
  if (typeof ctx.beginPath === "function" && typeof ctx.stroke === "function") {
    drawBoundingWireframe(
      ctx,
      { vertices: [], faces: [], center: packed.center, radius: packed.radius },
      scale,
      cx,
      cy,
      yaw,
      pitch,
    );
    const totalFaces = packed.faceCount;
    const stride = Math.max(1, Math.ceil(totalFaces / MAX_SIMPLIFIED_EDGES));
    const pos = packed.positions;
    const idx = packed.indices;
    ctx.strokeStyle = "#38bdf8";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i < totalFaces; i += stride) {
      const f = i * 3;
      const i0 = (idx[f] ?? 0) * 3;
      const i1 = (idx[f + 1] ?? 0) * 3;
      const i2 = (idx[f + 2] ?? 0) * 3;
      const p0 = rotatePoint3d(
        [pos[i0] ?? 0, pos[i0 + 1] ?? 0, pos[i0 + 2] ?? 0],
        packed.center,
        yaw,
        pitch,
      );
      const p1 = rotatePoint3d(
        [pos[i1] ?? 0, pos[i1 + 1] ?? 0, pos[i1 + 2] ?? 0],
        packed.center,
        yaw,
        pitch,
      );
      const p2 = rotatePoint3d(
        [pos[i2] ?? 0, pos[i2 + 1] ?? 0, pos[i2 + 2] ?? 0],
        packed.center,
        yaw,
        pitch,
      );
      ctx.moveTo(cx + p0[0] * scale, cy - p0[1] * scale);
      ctx.lineTo(cx + p1[0] * scale, cy - p1[1] * scale);
      ctx.lineTo(cx + p2[0] * scale, cy - p2[1] * scale);
      ctx.lineTo(cx + p0[0] * scale, cy - p0[1] * scale);
      sampledFaces += 1;
    }
    ctx.stroke();
  }
  drawSimplifiedNotice(ctx, w, h, reason);
  return sampledFaces;
}
