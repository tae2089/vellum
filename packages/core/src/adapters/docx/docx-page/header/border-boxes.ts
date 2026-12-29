import type { LayoutLine, LayoutParagraphBox } from "../../docx-layout-types.js";
import { rowCells } from "./table-layout.js";

const edge = (spec: string) => {
  const [side = "", color = "000000", size = "0.5"] = spec.split(":");
  return { side, border: { style: "single" as const, color: `#${color}`, sizePt: Number(size) } };
};

type HeaderBox = LayoutParagraphBox & { inHeader?: boolean };

/** Borders of a paragraph, or borders and shading of the cells of a table row. */
export function borderBoxes(spec: string, line: LayoutLine): HeaderBox[] {
  const [columns = "", list = ""] = spec.split("|");
  const borders = Object.fromEntries(
    list
      .split(",")
      .filter(Boolean)
      .map((e) => [edge(e).side, edge(e).border]),
  );
  const box = { y: line.y, height: line.height };
  if (!columns) return [{ ...box, x: line.x, width: line.width, borders }];
  const insideV = borders.insideV;
  const insideH = borders.insideH;
  return rowCells(spec).map((cell) => ({
    ...box,
    x: line.x + cell.x,
    width: cell.width,
    // A fill has to be painted before the header's text, unlike the body's boxes (#3430).
    ...(cell.shading ? { shading: `#${cell.shading}`, inHeader: true } : {}),
    borders: {
      ...borders,
      top: borders.top ?? insideH,
      bottom: borders.bottom ?? insideH,
      left: borders.left ?? insideV,
      right: borders.right ?? insideV,
    },
  }));
}
