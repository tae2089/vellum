import { expect, it, vi } from "vitest";
import { parseAnchorGeometry } from "../src/adapters/xlsx/xlsx-drawings.js";
import { drawSheetCharts, prepareSheetImages } from "../src/adapters/xlsx/xlsx-overlays.js";
import type { XlsxGridLayout } from "../src/adapters/xlsx/xlsx-renderer.js";
import type { XlsxSheet } from "../src/adapters/xlsx/xlsx-types.js";

it.each([0, 3])(
  "respects chart and image end offsets of %i pixels, including smaller anchors",
  async (offset) => {
    const emu = offset * 9525;
    const anchor = parseAnchorGeometry(
      `<xdr:from><xdr:col>0</xdr:col><xdr:row>0</xdr:row></xdr:from><xdr:to><xdr:col>1</xdr:col><xdr:colOff>${emu}</xdr:colOff><xdr:row>1</xdr:row><xdr:rowOff>${emu}</xdr:rowOff></xdr:to>`,
      false,
    );
    const layout = {
      colXs: [20, 90],
      colWidths: [70, 120],
      rowYs: [60, 80],
      rowHeights: [20, 36],
      rowStart: 0,
      rowEnd: 2,
    } as XlsxGridLayout;
    const sheet = {
      charts: [{ ...anchor, chart: null }],
      images: [{ ...anchor, mediaPath: "test.png" }],
    } as XlsxSheet;
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      fillText: vi.fn(),
    };
    drawSheetCharts(ctx as unknown as CanvasRenderingContext2D, sheet, layout);
    expect(ctx.fillRect).toHaveBeenCalledWith(20, 60, 70 + offset, 20 + offset);
    const [image] = await prepareSheetImages(sheet, layout, undefined, new Map());
    expect(image?.bounds).toEqual({ x: 20, y: 60, width: 70 + offset, height: 20 + offset });
  },
);
