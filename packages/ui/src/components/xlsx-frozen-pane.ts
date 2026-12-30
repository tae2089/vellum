import type { PageInfo } from "@vellum-sdk/core";
import { html, nothing } from "lit";
import { elementStyle } from "../styles/element-style.js";

const MAX_STRIP_PIXELS = 1_000_000;
type Axis = "rows" | "columns" | "corner";

/** The sticky strips reuse the appearance of the current canvas and don't participate in input. */
export function renderXlsxFrozenPane(page: PageInfo) {
  const pane = page.xlsxFrozenPane;
  if (!pane) return nothing;
  const row = pane.rowHeight / page.height;
  const col = pane.columnWidth / page.width;
  const layer = (axis: Axis, width: number, height: number) => {
    const lockX = axis !== "rows";
    const lockY = axis !== "columns";
    const right = lockX && pane.rightToLeft;
    return html`<canvas
      width="0" height="0"
      data-xlsx-frozen=${axis}
      data-xlsx-frozen-width=${width}
      data-xlsx-frozen-height=${height}
      data-xlsx-frozen-origin=${right ? "right" : "left"}
      ${elementStyle({
        "grid-area": "1 / 1",
        position: "sticky",
        width: `${width * 100}%`,
        height: `${height * 100}%`,
        "z-index": axis === "corner" ? "2" : "1",
        ...(lockY ? { top: "0px" } : {}),
        ...(lockX ? (right ? { right: "0px", "justify-self": "end" } : { left: "0px" }) : {}),
      })}
    ></canvas>`;
  };
  return html`<div aria-hidden="true" ${elementStyle({
    position: "absolute",
    inset: "0",
    display: "grid",
    "align-items": "start",
    "justify-items": "start",
    "grid-template": "minmax(0, 1fr) / minmax(0, 1fr)",
    "pointer-events": "none",
    "z-index": "3",
  })}>
    ${row > 0 ? layer("rows", 1, row) : nothing}
    ${col > 0 ? layer("columns", col, 1) : nothing}
    ${row > 0 && col > 0 ? layer("corner", col, row) : nothing}
  </div>`;
}

function pinToUnpaddedEdge(strip: HTMLCanvasElement, padding: CSSStyleDeclaration): void {
  // Sticky offsets are relative to the scrollport's padded edge. Don't leave
  // a strip of scrolled cells between the frozen pane and the viewport.
  const axis = strip.dataset.xlsxFrozen;
  if (axis !== "columns") strip.style.top = `${-Number.parseFloat(padding.paddingTop)}px`;
  if (axis === "rows") return;
  if (strip.dataset.xlsxFrozenOrigin === "right")
    strip.style.right = `${-Number.parseFloat(padding.paddingRight)}px`;
  else strip.style.left = `${-Number.parseFloat(padding.paddingLeft)}px`;
}

/** Crop at raster density after painting, with bounded allocations for large frozen bands. */
export function paintXlsxFrozenPane(slot: HTMLElement, source: HTMLCanvasElement): void {
  if (!source.width || !source.height) return;
  const viewport = slot.closest(".viewport");
  const padding = viewport && getComputedStyle(viewport);
  for (const strip of slot.querySelectorAll<HTMLCanvasElement>("canvas[data-xlsx-frozen]")) {
    if (padding) pinToUnpaddedEdge(strip, padding);
    const w = Math.round(source.width * Number(strip.dataset.xlsxFrozenWidth));
    const h = Math.round(source.height * Number(strip.dataset.xlsxFrozenHeight));
    if (!(w > 0 && w <= source.width && h > 0 && h <= source.height)) continue;
    const sample = Math.min(1, Math.sqrt(MAX_STRIP_PIXELS / (w * h)));
    strip.width = Math.max(1, Math.floor(w * sample));
    strip.height = Math.max(1, Math.floor(h * sample));
    const x = strip.dataset.xlsxFrozenOrigin === "right" ? source.width - w : 0;
    strip.getContext("2d")?.drawImage(source, x, 0, w, h, 0, 0, strip.width, strip.height);
  }
}
