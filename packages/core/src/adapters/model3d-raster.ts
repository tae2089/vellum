import type { Mesh3d, Vec3 } from "./model3d-adapter.js";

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

function rasterizeTriangle(
  pixels: Uint8ClampedArray,
  zBuf: Float32Array,
  w: number,
  h: number,
  s0x: number,
  s0y: number,
  z0: number,
  s1x: number,
  s1y: number,
  z1: number,
  s2x: number,
  s2y: number,
  z2: number,
  rgb: readonly [number, number, number],
): void {
  const area = (s1x - s0x) * (s2y - s0y) - (s2x - s0x) * (s1y - s0y);
  if (Math.abs(area) < 1e-4) return;
  const invArea = 1 / area;
  const minX = Math.max(0, Math.floor(Math.min(s0x, s1x, s2x)));
  const maxX = Math.min(w - 1, Math.ceil(Math.max(s0x, s1x, s2x)));
  const minY = Math.max(0, Math.floor(Math.min(s0y, s1y, s2y)));
  const maxY = Math.min(h - 1, Math.ceil(Math.max(s0y, s1y, s2y)));
  const edgeEps = Math.max(0.012, 1.15 / Math.sqrt(Math.abs(area)));
  for (let py = minY; py <= maxY; py++) {
    const fy = py + 0.5;
    for (let px = minX; px <= maxX; px++) {
      const fx = px + 0.5;
      const w0 = ((s1x - fx) * (s2y - fy) - (s2x - fx) * (s1y - fy)) * invArea;
      const w1 = ((s2x - fx) * (s0y - fy) - (s0x - fx) * (s2y - fy)) * invArea;
      const w2 = 1 - w0 - w1;
      if (w0 < -1e-4 || w1 < -1e-4 || w2 < -1e-4) continue;
      const z = w0 * z0 + w1 * z1 + w2 * z2;
      const idx = py * w + px;
      if (z <= (zBuf[idx] ?? Number.NEGATIVE_INFINITY)) continue;
      zBuf[idx] = z;
      const isEdge = w0 < edgeEps || w1 < edgeEps || w2 < edgeEps;
      const off = idx * 4;
      if (isEdge) {
        pixels[off] = Math.round(rgb[0] * 0.48 + 15 * 0.52);
        pixels[off + 1] = Math.round(rgb[1] * 0.48 + 23 * 0.52);
        pixels[off + 2] = Math.round(rgb[2] * 0.48 + 42 * 0.52);
      } else {
        pixels[off] = rgb[0];
        pixels[off + 1] = rgb[1];
        pixels[off + 2] = rgb[2];
      }
      pixels[off + 3] = 255;
    }
  }
}

/**
 * Software per-pixel Z-buffer rasterizer so closed prisms, elongated faces, and
 * intersecting meshes never suffer painter's-algorithm depth inversion (#1505).
 */
export function renderMeshZBuffer(
  ctx: CanvasRenderingContext2D,
  mesh: Mesh3d,
  w: number,
  h: number,
  yaw: number,
  pitch: number,
  zoom: number,
): void {
  const rw = Math.max(1, Math.round(w));
  const rh = Math.max(1, Math.round(h));
  const pixels = new Uint8ClampedArray(rw * rh * 4);
  for (let i = 0; i < rw * rh; i++) {
    const off = i * 4;
    pixels[off] = 15;
    pixels[off + 1] = 23;
    pixels[off + 2] = 42;
    pixels[off + 3] = 255;
  }
  const zBuf = new Float32Array(rw * rh);
  zBuf.fill(Number.NEGATIVE_INFINITY);

  const scale = (Math.min(rw, rh) * 0.36 * zoom) / mesh.radius;
  const cx = rw / 2;
  const cy = rh / 2;
  const transformed = mesh.vertices.map((v) => rotatePoint3d(v, mesh.center, yaw, pitch));

  for (const [a, b, c] of mesh.faces) {
    const p0 = transformed[a];
    const p1 = transformed[b];
    const p2 = transformed[c];
    if (!p0 || !p1 || !p2) continue;
    const ux = p1[0] - p0[0];
    const uy = p1[1] - p0[1];
    const uz = p1[2] - p0[2];
    const vx = p2[0] - p0[0];
    const vy = p2[1] - p0[1];
    const vz = p2[2] - p0[2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const nLen = Math.hypot(nx, ny, nz) || 1;
    const shade = Math.max(0.18, Math.min(1, Math.abs(nx * 0.35 + ny * 0.45 + nz * 0.82) / nLen));
    const rgb: readonly [number, number, number] = [
      Math.round(56 + shade * 145),
      Math.round(115 + shade * 115),
      Math.round(190 + shade * 60),
    ];
    rasterizeTriangle(
      pixels,
      zBuf,
      rw,
      rh,
      cx + p0[0] * scale,
      cy - p0[1] * scale,
      p0[2],
      cx + p1[0] * scale,
      cy - p1[1] * scale,
      p1[2],
      cx + p2[0] * scale,
      cy - p2[1] * scale,
      p2[2],
      rgb,
    );
  }

  if (typeof ImageData === "undefined" && typeof ctx.createImageData !== "function") return;
  const imgData =
    typeof ImageData !== "undefined" ? new ImageData(pixels, rw, rh) : ctx.createImageData(rw, rh);
  if (typeof ImageData === "undefined") imgData.data.set(pixels);
  if (typeof OffscreenCanvas !== "undefined") {
    const off = new OffscreenCanvas(rw, rh);
    const octx = off.getContext("2d");
    if (octx) {
      octx.putImageData(imgData, 0, 0);
      ctx.drawImage(off, 0, 0, w, h);
      return;
    }
  }
  if (typeof document !== "undefined") {
    const off = document.createElement("canvas");
    off.width = rw;
    off.height = rh;
    const octx = off.getContext("2d");
    if (octx) {
      octx.putImageData(imgData, 0, 0);
      ctx.drawImage(off, 0, 0, w, h);
      return;
    }
  }
  ctx.putImageData(imgData, 0, 0);
}
