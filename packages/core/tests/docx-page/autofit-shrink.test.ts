import { describe, expect, it } from "vitest";
import { extractShapeFromRun } from "../../src/adapters/docx/docx-notes.js";

/** The height of a 150pt wide auto-fit box saved `saved` points tall with `lines` paragraphs. */
function height(saved: number, lines: number, fit = "<a:spAutoFit/>") {
  const paragraphs = "<w:p><w:r><w:t>row</w:t></w:r></w:p>".repeat(lines);
  return (
    extractShapeFromRun(
      `<wp:extent cx="1905000" cy="${saved * 12700}"/><wps:wsp><wps:spPr/><wps:txbx><w:txbxContent>${paragraphs}</w:txbxContent></wps:txbx><wps:bodyPr>${fit}</wps:bodyPr></wps:wsp>`,
    )?.heightPt ?? 0
  );
}

describe("#3485 auto-fit box that is taller than its text", () => {
  it("shrinks to the text", () => {
    expect(height(200, 1)).toBeLessThan(40);
  });

  // A size Word saved for the text stays, a short one grows, and fixed boxes are left alone.
  it("keeps a height that fits, grows a short one and ignores fixed boxes", () => {
    const fitted = height(200, 4);
    expect(height(Math.ceil(fitted * 1.2), 4)).toBe(Math.ceil(fitted * 1.2));
    expect(height(20, 4)).toBeCloseTo(fitted);
    expect(height(200, 1, "")).toBe(200);
  });
});
