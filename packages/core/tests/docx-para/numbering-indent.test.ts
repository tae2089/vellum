import { expect, test } from "vitest";
import { layoutParagraphIntoLines } from "../../src/adapters/docx/docx-layout-extras.js";
import { estimateTextWidth } from "../../src/adapters/docx/docx-metrics.js";
import { parseNumbering } from "../../src/adapters/docx/docx-numbering.js";
import { listLineIndents } from "../../src/adapters/docx/docx-para/list-indent-layout.js";
import { DEFAULT_RUN_STYLE } from "../../src/adapters/docx/docx-types.js";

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

test("#2839 reads the numbering-level hanging indent as signed points", () => {
  const numbering = parseNumbering(`<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0">
    <w:pPr><w:ind w:left="1in" w:hanging="0.25in"/></w:pPr>
    </w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>`);
  expect(numbering.get("1:0")).toMatchObject({ indentLeft: 72, firstLineIndent: -18 });
});

test.each(["I.", "VIII."])(
  "#2839 anchors %s at hanging while body stays at left indent",
  (listMarker) => {
    const { lines } = layoutParagraphIntoLines(
      {
        kind: "paragraph",
        align: "left",
        indentLeft: 60,
        firstLineIndent: -48,
        spaceBefore: 0,
        spaceAfter: 0,
        listMarker,
        runs: [{ text: "Alpha beta gamma delta", style: DEFAULT_RUN_STYLE }],
      },
      10,
      15,
      130,
    );
    const [first, second] = lines;
    expect((first?.x ?? 0) - (first?.listMarkerOffset ?? 0)).toBeCloseTo(22);
    expect(first?.x).toBeCloseTo(70);
    expect(second?.x).toBeCloseTo(70);
    expect(second?.listMarker).toBeUndefined();
  },
);

test.each([
  ["right", 1],
  ["center", 0.5],
] as const)("#2936 aligns %s marker ink on the hanging anchor", (align, shift) => {
  for (const listMarker of ["9.", "10."]) {
    const line = listLineIndents({
      kind: "paragraph",
      align: "left",
      indentLeft: 48,
      firstLineIndent: -32,
      spaceBefore: 0,
      spaceAfter: 0,
      listMarker,
      listMarkerAlign: align,
      runs: [{ text: "Item", style: DEFAULT_RUN_STYLE }],
    });
    const width = estimateTextWidth(listMarker, { ...DEFAULT_RUN_STYLE, fontFamily: "sans-serif" });
    expect(line.firstIndent - line.markerOffset + width * shift).toBeCloseTo(16);
    expect(line.firstIndent).toBeCloseTo(48);
  }
});
