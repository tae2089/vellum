import { expect, test } from "vitest";
import { layoutTabbedParagraphLines } from "../../src/adapters/docx/docx-tab-wrap.js";
import { DEFAULT_RUN_STYLE, type DocxTabStop } from "../../src/adapters/docx/docx-types.js";

function positioned(leader: DocxTabStop["leader"]) {
  return (
    layoutTabbedParagraphLines(
      [{ text: "Left\tRight", style: DEFAULT_RUN_STYLE }],
      [{ posPt: 100, align: "right", leader }],
      0,
      0,
      180,
      180,
    )?.[0]?.runs ?? []
  );
}

test("#2806 heavy and middle-dot leaders occupy the tab gap", () => {
  const heavy = positioned("heavy");
  expect(heavy[1]).toMatchObject({ heavyTabLeader: true, text: "" });
  expect(heavy[1]?.width).toBeGreaterThan(20);
  const middle = positioned("middleDot");
  expect(middle[1]?.text).toMatch(/^·{3,}$/);
  expect(middle[2]?.x).toBeCloseTo(heavy[2]?.x ?? 0);
});
