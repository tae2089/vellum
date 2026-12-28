import { expect, test } from "vitest";
import { layoutParagraphIntoLines } from "../../src/adapters/docx/docx-layout-extras.js";
import { estimateTextWidth } from "../../src/adapters/docx/docx-metrics.js";
import { DEFAULT_RUN_STYLE, type DocxRunStyle } from "../../src/adapters/docx/docx-types.js";

test("#3406 a fraction reserves ink above and below the baseline but preserves its linear text", () => {
  const plain = { ...DEFAULT_RUN_STYLE, fontSize: 20 };
  const style: DocxRunStyle = { ...plain, math: [{ num: ["123"], den: ["456"], bar: true }] };
  const text = "123/456";
  const para = {
    kind: "paragraph" as const,
    align: "left" as const,
    indentLeft: 0,
    spaceBefore: 0,
    spaceAfter: 0,
    runs: [{ text, style }],
  };
  const laid = layoutParagraphIntoLines(para, 0, 0, 40);
  expect(laid.lines).toHaveLength(1);
  expect(laid.lines[0]?.runs[0]?.text).toBe(text);
  expect(laid.lines[0]?.baseline).toBeGreaterThan(17);
  expect(laid.totalHeight).toBeGreaterThan(30);
  expect(laid.lines[0]?.width).toBeLessThan(estimateTextWidth(text, plain));
});
