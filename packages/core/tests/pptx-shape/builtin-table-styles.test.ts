import { expect, it, vi } from "vitest";
import {
  drawPptxTable,
  resolvePptxTablePalette,
} from "../../src/adapters/pptx/pptx-table-render.js";

it("#2797 no-style tables omit fill and correctly distinguish grid from no grid", () => {
  const fillRect = vi.fn();
  const strokeRect = vi.fn();
  const ctx = { fillRect, strokeRect, fillText: vi.fn() } as unknown as CanvasRenderingContext2D;
  const table = { x: 0, y: 0, width: 100, height: 40, rows: [[""]], firstRow: true };
  drawPptxTable(
    ctx,
    { ...table, tableStyleId: "{2D5ABB26-0587-4C30-8999-92F81FD0307C}" },
    "sans-serif",
  );
  expect(fillRect).not.toHaveBeenCalled();
  expect(strokeRect).not.toHaveBeenCalled();
  drawPptxTable(
    ctx,
    { ...table, tableStyleId: "{5940675A-B579-460E-94D1-54222C63F5DA}" },
    "sans-serif",
  );
  expect(fillRect).not.toHaveBeenCalled();
  expect(strokeRect).toHaveBeenCalledOnce();
  expect(ctx.strokeStyle).toBe("#000000");
});

it("#2797 distinguishes representative light, dark, and themed table styles", () => {
  const light = resolvePptxTablePalette("{9D7B26C5-4107-4FEC-AEDC-1716B250A1EF}");
  const dark = resolvePptxTablePalette("{E8034E78-7F5D-4C2E-B375-FC64B27BC917}");
  const themed = resolvePptxTablePalette("{3C2FFA5D-87B4-456A-9821-1D502468CF0F}", "#c00000");
  expect(light.headerFill).toBe("");
  expect(dark.headerFill).toBe("#000000");
  expect(themed.headerFill).toBe("#c00000");
});
