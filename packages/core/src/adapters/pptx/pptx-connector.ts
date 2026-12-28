import { applyLineDash, resolveLinearGradientFill } from "./pptx-geometry.js";
import type { PptxConnector } from "./pptx-types.js";

type Point = readonly [number, number];

function getAdj(conn: PptxConnector, name: string, fallback: number): number {
  const v = conn.adjustments?.[name];
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

/** Computes orthogonal control/bend vertices for `bentConnector2..5` and `curvedConnector2..5` (#1673). */
export function buildConnectorPoints(conn: PptxConnector): Point[] {
  const x1 = conn.x;
  const y1 = conn.y;
  const w = conn.width;
  const h = conn.height;
  const x2 = x1 + w;
  const y2 = y1 + h;
  const kind = conn.connectorType ?? "";
  if (kind === "lineInv")
    return [
      [x1, y2],
      [x2, y1],
    ];
  if (kind === "bentConnector2" || kind === "curvedConnector2") {
    return [
      [x1, y1],
      [x2, y1],
      [x2, y2],
    ];
  }
  if (kind === "bentConnector3" || kind === "curvedConnector3") {
    const mx = x1 + w * getAdj(conn, "adj1", 0.5);
    return [
      [x1, y1],
      [mx, y1],
      [mx, y2],
      [x2, y2],
    ];
  }
  if (kind === "bentConnector4" || kind === "curvedConnector4") {
    const mx = x1 + w * getAdj(conn, "adj1", 0.5);
    const my = y1 + h * getAdj(conn, "adj2", 0.5);
    return [
      [x1, y1],
      [mx, y1],
      [mx, my],
      [x2, my],
      [x2, y2],
    ];
  }
  if (kind === "bentConnector5" || kind === "curvedConnector5") {
    const mx1 = x1 + w * getAdj(conn, "adj1", 0.5);
    const my = y1 + h * getAdj(conn, "adj2", 0.5);
    const mx2 = x1 + w * getAdj(conn, "adj3", 0.5);
    return [
      [x1, y1],
      [mx1, y1],
      [mx1, my],
      [mx2, my],
      [mx2, y2],
      [x2, y2],
    ];
  }
  return [
    [x1, y1],
    [x2, y2],
  ];
}

function distSq(a: Point, b: Point): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  return dx * dx + dy * dy;
}

/** Finds the tangent angle pointing INTO the end vertex along the last non-degenerate segment. */
export function computeConnectorEndAngle(pts: readonly Point[], isTail: boolean): number {
  if (pts.length < 2) return 0;
  if (isTail) {
    const end = pts[pts.length - 1] as Point;
    for (let i = pts.length - 2; i >= 0; i--) {
      const prev = pts[i] as Point;
      if (distSq(prev, end) > 1e-6) return Math.atan2(end[1] - prev[1], end[0] - prev[0]);
    }
    return 0;
  }
  const start = pts[0] as Point;
  for (let i = 1; i < pts.length; i++) {
    const next = pts[i] as Point;
    if (distSq(next, start) > 1e-6) return Math.atan2(start[1] - next[1], start[0] - next[0]);
  }
  return Math.PI;
}

function traceCurvedConnector(ctx: CanvasRenderingContext2D, pts: readonly Point[]): void {
  const p0 = pts[0];
  if (!p0) return;
  ctx.moveTo(p0[0], p0[1]);
  if (pts.length === 3 && pts[1] && pts[2]) {
    ctx.quadraticCurveTo(pts[1][0], pts[1][1], pts[2][0], pts[2][1]);
    return;
  }
  if (pts.length === 4 && pts[1] && pts[2] && pts[3]) {
    ctx.bezierCurveTo(pts[1][0], pts[1][1], pts[2][0], pts[2][1], pts[3][0], pts[3][1]);
    return;
  }
  for (let i = 1; i < pts.length - 1; i++) {
    const curr = pts[i] as Point;
    const next = pts[i + 1] as Point;
    if (i === pts.length - 2) {
      ctx.quadraticCurveTo(curr[0], curr[1], next[0], next[1]);
    } else {
      ctx.quadraticCurveTo(curr[0], curr[1], (curr[0] + next[0]) / 2, (curr[1] + next[1]) / 2);
    }
  }
}

function drawArrowHead(
  ctx: CanvasRenderingContext2D,
  tipX: number,
  tipY: number,
  angle: number,
  size: number,
  color: string,
): void {
  ctx.save();
  ctx.translate(tipX, tipY);
  ctx.rotate(angle);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(-size, -size * 0.5);
  ctx.lineTo(-size, size * 0.5);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

/** Draws straight, bent (`bentConnector2..5`), or curved (`curvedConnector2..5`) connectors with tangent-aligned arrowheads (#1673). */
export function drawConnectorPath(ctx: CanvasRenderingContext2D, conn: PptxConnector): void {
  const pts = buildConnectorPoints(conn);
  const first = pts[0];
  const last = pts[pts.length - 1];
  if (!first || !last) return;
  const isCurved = Boolean(conn.connectorType?.startsWith("curvedConnector"));
  ctx.save();
  ctx.strokeStyle = conn.strokeGradient
    ? resolveLinearGradientFill(ctx, conn.strokeGradient, conn.x, conn.y, conn.width, conn.height)
    : conn.strokeColor;
  ctx.lineWidth = conn.strokeWidth;
  applyLineDash(ctx, conn.dashStyle, conn.strokeWidth);
  ctx.beginPath();
  if (isCurved && pts.length >= 3) {
    traceCurvedConnector(ctx, pts);
  } else {
    ctx.moveTo(first[0], first[1]);
    for (let i = 1; i < pts.length; i++) {
      const p = pts[i] as Point;
      ctx.lineTo(p[0], p[1]);
    }
  }
  ctx.stroke();
  ctx.restore();
  const arrowSz = Math.max(6, conn.strokeWidth * 3.2);
  if (conn.tailEnd) {
    const tailAng = computeConnectorEndAngle(pts, true);
    drawArrowHead(ctx, last[0], last[1], tailAng, arrowSz, conn.strokeColor);
  }
  if (conn.headEnd) {
    const headAng = computeConnectorEndAngle(pts, false);
    drawArrowHead(ctx, first[0], first[1], headAng, arrowSz, conn.strokeColor);
  }
}
