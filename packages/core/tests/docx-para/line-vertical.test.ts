import { expect, test } from "vitest";
import { layoutParagraphIntoLines } from "../../src/adapters/docx/docx-layout-extras.js";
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
