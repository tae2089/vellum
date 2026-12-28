import { expect, it } from "vitest";
import { parseShapeStyle, positionShapeRuns } from "../src/adapters/xlsx/xlsx-shape.js";

it("keeps worksheet run formatting and logical search offsets across paragraphs", () => {
  const parsed = parseShapeStyle(`<xdr:txBody><a:p>
 <a:r><a:rPr b="1"><a:solidFill><a:srgbClr val="ff0000"/></a:solidFill></a:rPr><a:t>AA</a:t></a:r>
 <a:r><a:rPr i="1"/><a:t>&amp;</a:t></a:r></a:p><a:p><a:r><a:t>한글</a:t></a:r></a:p></xdr:txBody>`);
  expect(parsed.text).toBe("AA&\n한글");
  const runs = positionShapeRuns(
    { ...parsed, fromCol: 0, fromRow: 0, toCol: 1, toRow: 1 },
    { x: 0, y: 0, width: 100, height: 60 },
    (text) => text.length * 10,
  );
  expect(runs[0]).toMatchObject({ bold: true, color: "#ff0000", offset: 0 });
  expect(runs[1]).toMatchObject({ bold: false, italic: true, offset: 2 });
  expect(runs[2]).toMatchObject({ offset: 4 });
  for (const [i, x] of [19.6, 34.6, 19.6].entries()) expect(runs[i]?.x).toBeCloseTo(x);
});
