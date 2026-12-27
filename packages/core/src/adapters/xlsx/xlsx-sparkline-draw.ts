import type { XlsxGridLayout } from "./xlsx-renderer.js";
import type { XlsxSheet, XlsxSparkline } from "./xlsx-types.js";

function drawSparklineBars(
  ctx: CanvasRenderingContext2D,
  sp: XlsxSparkline,
  px: number,
  py: number,
  pw: number,
  ph: number,
): void {
  const vals = sp.values.filter((v) => v !== null);
  const barW = Math.max(2, pw / vals.length - 1);
  const midY = py + ph / 2;
  const maxAbs = Math.max(...vals.map(Math.abs), 1);
  vals.forEach((v, i) => {
    const bx = px + i * (pw / vals.length);
    ctx.fillStyle = v < 0 ? (sp.negativeColor ?? "#dc2626") : sp.color;
    if (sp.type === "stacked") {
      ctx.fillRect(bx, v >= 0 ? py + 1 : midY + 1, barW, Math.max(2, ph / 2 - 2));
      return;
    }
    const bh = Math.max(2, (Math.abs(v) / maxAbs) * (ph - 2));
    ctx.fillRect(bx, v >= 0 ? py + ph - bh : midY, barW, bh);
  });
}

/** Draws cell sparklines (line, column, stacked win/loss) inside target cell bounds (#1696). */
export function drawSheetSparklines(
  ctx: CanvasRenderingContext2D,
  sheet: XlsxSheet,
  layout: XlsxGridLayout,
): void {
  for (const sp of sheet.sparklines ?? []) {
    if (sp.row < layout.rowStart || sp.row >= layout.rowEnd || sp.values.length === 0) continue;
    const x = layout.colXs[sp.col];
    const y = layout.rowYs[sp.row - layout.rowStart];
    const w = layout.colWidths[sp.col] ?? 0;
    const h = layout.rowHeights[sp.row - layout.rowStart] ?? 0;
    if (x === undefined || y === undefined || w < 10 || h < 8) continue;
    const px = x + 3;
    const py = y + 3;
    const pw = w - 6;
    const ph = h - 6;
    ctx.save();
    if (sp.type === "line") {
      const vals = sp.values.filter((v) => v !== null);
      const min = Math.min(...vals);
      const span = Math.max(...vals) - min || 1;
      ctx.strokeStyle = sp.color;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      vals.forEach((v, i) => {
        const vx = px + (vals.length === 1 ? pw / 2 : (i / (vals.length - 1)) * pw);
        const vy = py + ph - ((v - min) / span) * ph;
        if (i === 0) ctx.moveTo(vx, vy);
        else ctx.lineTo(vx, vy);
      });
      ctx.stroke();
    } else {
      drawSparklineBars(ctx, sp, px, py, pw, ph);
    }
    ctx.restore();
  }
}
