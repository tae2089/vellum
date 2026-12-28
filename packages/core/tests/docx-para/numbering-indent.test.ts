import { expect, test } from "vitest";
import { parseNumbering } from "../../src/adapters/docx/docx-numbering.js";

test.each([
  ['w:left="1440"', 72],
  ['w:left="1in"', 72],
  ['w:start="1cm"', 72 / 2.54],
  ['w:left="0"', 0],
])("#2991 converts indent %s to points", (attributes, points) => {
  const numbering = parseNumbering(`<w:numbering>
    <w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0">
      <w:pPr><w:ind ${attributes}/></w:pPr>
    </w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>
    </w:numbering>`);
  expect(numbering.get("1:0")?.indentLeft).toBeCloseTo(points);
});
