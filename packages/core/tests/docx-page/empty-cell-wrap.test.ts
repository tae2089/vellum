import { describe, expect, it } from "vitest";
import { anchoredBox } from "../../src/adapters/docx/docx-anchor.js";
import type { LayoutCell } from "../../src/adapters/docx/docx-layout-types.js";

/** Where a picture anchored 54pt from the page top lands, its paragraph at y=200. */
function placedY(cell: Partial<LayoutCell>) {
  const frame = {
    current: {
      lines: [],
      cells: [{ x: 72, y: 72, width: 200, height: 60, lines: [], ...cell }],
      pageIndex: 0,
    },
    widthPt: 595,
    heightPt: 842,
    marginLeft: 72,
    marginTop: 72,
    pageSetup: { marginRight: 72, marginBottom: 72 },
    contentWidth: 451,
    columnWidth: 451,
    y: 200,
  };
  const anchor = {
    relative: "column",
    align: "left",
    offset: 0,
    vertical: { relative: "page", offset: 54 },
    wrap: "square" as const,
    behind: false,
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
  };
  return anchoredBox(anchor, frame as never, 72, 100, 60).y;
}

describe("#3496 wrapping picture above its paragraph, over an empty cell", () => {
  it("stays level with the paragraph when the cell is painted", () => {
    expect(placedY({ shading: "#00ff00", borders: {} })).toBe(200);
    expect(placedY({})).toBe(200);
  });

  // A cell of a layout table paints nothing: covering it hides nothing.
  it("keeps its place over an unpainted cell", () => {
    expect(placedY({ borders: {} })).toBe(54);
  });
});
