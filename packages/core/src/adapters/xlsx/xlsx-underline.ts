import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import type { XlsxUnderline } from "./xlsx-types.js";

export function parseUnderline(xml: string): XlsxUnderline | undefined {
  const block = matchTagBlocks(xml, "u")[0];
  if (!block) return;
  const val = getXmlAttr(block.header, "val")?.toLowerCase();
  if (val === "double") return "double";
  if (val === "doubleaccounting") return "doubleAccounting";
  return val !== "none" && val !== "false" && val !== "0";
}

export function drawUnderline(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  kind: XlsxUnderline,
) {
  if (!kind) return;
  // Keep the pair centered at the normal underline position to stay inside the cell clip.
  const offset = Math.max(1.5, ctx.lineWidth);
  const lines = kind === true ? [y] : [y - offset, y + offset];
  for (const line of lines) {
    ctx.beginPath();
    ctx.moveTo(x, line);
    ctx.lineTo(x + width, line);
    ctx.stroke();
  }
}
