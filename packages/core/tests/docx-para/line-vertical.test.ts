import { expect, test } from "vitest";
import {
  createEmptyDocxPage,
  layoutParagraphIntoLines,
  pushLineArtifacts,
} from "../../src/adapters/docx/docx-layout-extras.js";
import { DEFAULT_RUN_STYLE } from "../../src/adapters/docx/docx-types.js";

test("#2875 an exact line retains its height and places the baseline above its bottom", () => {
  const height = 12;
  const result = layoutParagraphIntoLines(
    {
      kind: "paragraph",
      align: "left",
      indentLeft: 0,
      spaceBefore: 0,
      spaceAfter: 0,
      lineSpacing: { rule: "exact", line: height * 20 },
      runs: [{ text: "Large", style: { ...DEFAULT_RUN_STYLE, fontSize: 24 } }],
    },
    30,
    40,
    300,
  );
  expect(result.totalHeight).toBe(height);
  expect(result.lines[0]?.baseline).toBeGreaterThan(0);
  expect(result.lines[0]?.baseline).toBeLessThanOrEqual(height - 3);
});

test("#2587 raised and lowered runs reserve height and have different selection rects", () => {
  const result = layoutParagraphIntoLines(
    {
      kind: "paragraph",
      align: "left",
      indentLeft: 0,
      spaceBefore: 0,
      spaceAfter: 0,
      runs: [
        { text: "Raised", style: { ...DEFAULT_RUN_STYLE, positionPt: 18 } },
        { text: "Lowered", style: { ...DEFAULT_RUN_STYLE, positionPt: -18 } },
      ],
    },
    30,
    40,
    300,
  );
  expect(result.totalHeight).toBeCloseTo(10 * 1.15 + 36);
  const line = result.lines[0];
  expect(line).toBeDefined();
  if (!line) return;
  const page = createEmptyDocxPage(0, 400, 600);
  pushLineArtifacts(page, line, { value: 0 }, { value: 0 });
  const [raised, lowered] = page.spans;
  expect(((lowered?.rect.top ?? 0) - (raised?.rect.top ?? 0)) * page.height).toBeCloseTo(36);
});

test.each([
  ["top", -22.1],
  ["center", -8.45],
  ["bottom", 5.2],
] as const)("#2614 aligns smaller runs at %s", (textAlignment, shift) => {
  const result = layoutParagraphIntoLines(
    {
      kind: "paragraph",
      align: "left",
      indentLeft: 0,
      spaceBefore: 0,
      spaceAfter: 0,
      textAlignment,
      runs: [
        { text: "Large", style: { ...DEFAULT_RUN_STYLE, fontSize: 36 } },
        { text: "Small", style: DEFAULT_RUN_STYLE },
      ],
    },
    40,
    30,
    300,
  );
  expect(result.lines[0]?.runs[0]?.baselineShift ?? 0).toBeCloseTo(0);
  expect(result.lines[0]?.runs[1]?.baselineShift).toBeCloseTo(shift);
});
