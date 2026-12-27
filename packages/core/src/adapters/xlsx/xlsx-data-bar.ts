/** Paints a conditional-formatting data bar behind the cell text. */
export function drawXlsxDataBar(
  ctx: CanvasRenderingContext2D,
  bar: { ratio: number; color: string } | undefined,
  rect: { x: number; y: number; w: number; h: number },
): void {
  if (!bar || bar.ratio <= 0) return;
  ctx.fillStyle = bar.color;
  ctx.fillRect(rect.x + 2, rect.y + 3, (rect.w - 4) * bar.ratio, Math.max(4, rect.h - 6));
}
