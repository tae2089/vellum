import type { DxfEntity, DxfLayerInfo, DxfPoint } from "./dxf-parser.js";
import { aciToHex, findLayerInfo, trueColorToHex } from "./dxf-tables.js";
import { drawDxfText } from "./dxf-text-render.js";

/** Resolves the effective stroke/fill hex color for a DXF entity given layer definitions (#1647, #1665). */
export function resolveEntityColor(
  e: DxfEntity,
  layers: Readonly<Record<string, DxfLayerInfo>>,
): string {
  const layerColor = findLayerInfo(layers, e.layer)?.colorHex ?? "#1d4ed8";
  if (e.trueColor !== undefined && Number.isFinite(e.trueColor)) {
    return trueColorToHex(e.trueColor);
  }
  if (e.colorIndex !== undefined && e.colorIndex !== 256 && e.colorIndex !== 0) {
    return aciToHex(e.colorIndex, layerColor);
  }
  return layerColor;
}

function tracePolylinePoints(
  ctx: CanvasRenderingContext2D,
  points: readonly DxfPoint[],
  closed: boolean,
  mapX: (x: number) => number,
  mapY: (y: number) => number,
): void {
  const first = points[0];
  if (!first) return;
  ctx.moveTo(mapX(first.x), mapY(first.y));
  for (let i = 1; i < points.length; i++) {
    const pt = points[i];
    if (pt) ctx.lineTo(mapX(pt.x), mapY(pt.y));
  }
  if (closed) ctx.closePath();
}

/** Draws a single parsed DXF entity (including even-odd solid hatches and proportional text) onto a 2D canvas context. */
export function drawDxfEntity(
  ctx: CanvasRenderingContext2D,
  e: DxfEntity,
  color: string,
  mapX: (x: number) => number,
  mapY: (y: number) => number,
  fitScale: number,
  renderScale = 1,
): void {
  if (e.kind === "text") {
    drawDxfText(ctx, e, color, mapX, mapY, fitScale, renderScale);
    return;
  }
  ctx.strokeStyle = color;
  ctx.beginPath();
  if (e.kind === "line") {
    ctx.moveTo(mapX(e.x1), mapY(e.y1));
    ctx.lineTo(mapX(e.x2), mapY(e.y2));
    ctx.stroke();
  } else if (e.kind === "circle") {
    ctx.arc(mapX(e.cx), mapY(e.cy), Math.max(1, e.r * fitScale), 0, Math.PI * 2);
    ctx.stroke();
  } else if (e.kind === "arc") {
    ctx.arc(
      mapX(e.cx),
      mapY(e.cy),
      Math.max(1, e.r * fitScale),
      (-e.startDeg * Math.PI) / 180,
      (-e.endDeg * Math.PI) / 180,
      true,
    );
    ctx.stroke();
  } else if (e.kind === "ellipse") {
    const rx = Math.max(1, Math.hypot(e.majorX, e.majorY) * fitScale);
    const ry = Math.max(1, rx * e.ratio);
    const rot = -Math.atan2(e.majorY, e.majorX);
    ctx.ellipse(mapX(e.cx), mapY(e.cy), rx, ry, rot, -e.endParam, -e.startParam, false);
    ctx.stroke();
  } else if (e.kind === "hatch") {
    ctx.fillStyle = color;
    for (const loop of e.loops) {
      if (loop.length >= 3) tracePolylinePoints(ctx, loop, true, mapX, mapY);
    }
    ctx.fill("evenodd");
  } else if (e.kind === "lwpolyline" && e.points.length > 0) {
    tracePolylinePoints(ctx, e.points, e.closed, mapX, mapY);
    ctx.stroke();
  }
}
