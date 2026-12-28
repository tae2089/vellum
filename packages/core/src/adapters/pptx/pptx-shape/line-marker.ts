const scale = { sm: 0.66, med: 1, lg: 1.55 } as const;
type Dimension = keyof typeof scale;
export interface PptxLineEndSize {
  width?: Dimension;
  length?: Dimension;
}

/** Draw a marker in a frame where +x points along the line to the end vertex. */
export function drawLineMarker(
  ctx: CanvasRenderingContext2D,
  point: readonly [number, number],
  angle: number,
  type: string,
  size: PptxLineEndSize | undefined,
  strokeWidth: number,
  color: string,
): void {
  const base = Math.max(6, strokeWidth * 3.2);
  const length = base * scale[size?.length ?? "med"];
  const halfWidth = (base * scale[size?.width ?? "med"]) / 2;
  ctx.save();
  ctx.translate(point[0], point[1]);
  ctx.rotate(angle);
  ctx.beginPath();
  if (type === "arrow") {
    ctx.moveTo(-length, -halfWidth);
    ctx.lineTo(0, 0);
    ctx.lineTo(-length, halfWidth);
    ctx.strokeStyle = color;
    ctx.lineWidth = strokeWidth;
    ctx.setLineDash?.([]);
    ctx.stroke();
  } else {
    ctx.fillStyle = color;
    traceFilledMarker(ctx, type, length, halfWidth);
    ctx.fill();
  }
  ctx.restore();
}

function traceFilledMarker(
  ctx: CanvasRenderingContext2D,
  type: string,
  length: number,
  halfWidth: number,
) {
  if (type === "oval" && typeof ctx.ellipse === "function") {
    ctx.ellipse(-length / 2, 0, length / 2, halfWidth, 0, 0, Math.PI * 2);
    return;
  }
  ctx.moveTo(0, 0);
  if (type === "diamond") {
    ctx.lineTo(-length / 2, -halfWidth);
    ctx.lineTo(-length, 0);
    ctx.lineTo(-length / 2, halfWidth);
  } else {
    ctx.lineTo(-length, -halfWidth);
    if (type === "stealth") ctx.lineTo(-length * 0.63, 0);
    ctx.lineTo(-length, halfWidth);
  }
  ctx.closePath();
}
