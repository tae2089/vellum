import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { extractShapeFromRun } from "../../src/adapters/docx/docx-notes.js";
import { parsedDocx } from "./parsed-docx.js";

const content = Array.from({ length: 10 }, (_, i) => `<w:p><w:r><w:t>a${i}</w:t></w:r></w:p>`).join(
  "",
);
const box = (bodyPr: string) =>
  extractShapeFromRun(
    `<wps:wsp><wps:spPr><a:xfrm><a:ext cx="1270000" cy="381000"/></a:xfrm></wps:spPr><wps:txbx><w:txbxContent>${content}</w:txbxContent></wps:txbx>${bodyPr}</wps:wsp>`,
  );
function lay(bodyPr: string) {
  const doc = parsedDocx(["after"]);
  const shape = box(bodyPr);
  if (shape) doc.blocks.unshift(shape);
  return layoutDocxDocument(doc).pages[0];
}

describe("#2594 spAutoFit text boxes", () => {
  it("grow to their text and push what follows", () => {
    const page = lay("<wps:bodyPr><a:spAutoFit/></wps:bodyPr>");
    const shape = page?.shapes[0];
    const bottom = (shape?.y ?? 0) + (shape?.height ?? 0);
    for (const line of shape?.lines ?? []) expect(line.y + line.height).toBeLessThanOrEqual(bottom);
    expect(shape?.lines).toHaveLength(10);
    expect(page?.lines[0]?.y).toBeGreaterThanOrEqual(bottom);
  });

  it("keep their size without it", () => {
    expect(lay("<wps:bodyPr/>")?.shapes[0]?.height).toBe(30);
  });
});
