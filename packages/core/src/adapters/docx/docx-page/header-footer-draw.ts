import type { HeaderTab } from "./header-tabs.js";

const DEFAULT_TAB_PT = 36;

/** Draws one line with tabs from the left margin; `ctx.textAlign` must be "left". */
export function drawTabbedLine(
  ctx: CanvasRenderingContext2D,
  line: string,
  stops: HeaderTab[],
  left: number,
  width: number,
  y: number,
): void {
  const resolved = stops
    .map((stop) => ({ ...stop, posPt: stop.relative ? stop.posPt * width : stop.posPt }))
    .sort((a, b) => a.posPt - b.posPt);
  let end = 0;
  for (const [i, segment] of line.split("\t").entries()) {
    const size = ctx.measureText(segment).width;
    let x = end;
    if (i > 0) {
      const stop = resolved.find((s) => s.posPt > end + 0.5);
      const pos = stop?.posPt ?? (Math.floor(end / DEFAULT_TAB_PT) + 1) * DEFAULT_TAB_PT;
      const shift = stop?.align === "right" ? size : stop?.align === "center" ? size / 2 : 0;
      x = Math.max(end, pos - shift);
    }
    if (segment) ctx.fillText(segment, left + x, y);
    end = x + size;
  }
}
