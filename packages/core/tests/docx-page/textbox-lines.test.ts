import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { extractShapeFromRun } from "../../src/adapters/docx/docx-notes.js";
import { parsedDocx } from "./parsed-docx.js";

const run = (text: string, props = "") => `<w:r><w:rPr>${props}</w:rPr>${text}</w:r>`;
const t = (text: string) => `<w:t xml:space="preserve">${text}</w:t>`;
const box = (content: string, bodyPr = "") =>
  extractShapeFromRun(
    `<wps:wsp><wps:spPr><a:xfrm><a:ext cx="2540000" cy="1905000"/></a:xfrm></wps:spPr><wps:txbx><w:txbxContent>${content}</w:txbxContent></wps:txbx>${bodyPr}</wps:wsp>`,
  );
function lines(content: string, bodyPr = "") {
  const doc = parsedDocx([]);
  const shape = box(content, bodyPr);
  if (shape) doc.blocks.push(shape);
  return layoutDocxDocument(doc).pages[0]?.shapes[0]?.lines ?? [];
}
const text = (list: ReturnType<typeof lines>) =>
  list.map((line) => line.runs.map((r) => r.text).join(""));

describe("#2594 text box paragraphs", () => {
  it("keeps paragraphs, breaks and tabs apart and wraps long text", () => {
    const laid = lines(
      `<w:p>${run(t("first"))}</w:p><w:p>${run(`${t("a")}<w:br/>${t("b")}<w:tab/>${t("c")}`)}</w:p><w:p>${run(t("long words ".repeat(20)))}</w:p>`,
    );
    expect(text(laid).slice(0, 2)).toEqual(["first", "a"]);
    expect(laid.length).toBeGreaterThan(5);
    // 200pt wide with 7.2pt insets on both sides.
    for (const line of laid)
      for (const r of line.runs) expect(r.x + r.width).toBeLessThanOrEqual(186);
    const tabbed = laid[2]?.runs ?? [];
    expect(tabbed.at(-1)?.x).toBeGreaterThanOrEqual(36);
  });

  it("keeps character formatting and alignment", () => {
    const [line] = lines(
      `<w:p><w:pPr><w:jc w:val="right"/></w:pPr>${run(t("bold"), "<w:b/>")}${run(t("red"), '<w:color w:val="FF0000"/>')}</w:p>`,
    );
    expect(line?.runs.map((r) => [r.style.bold, r.style.color])).toEqual([
      [true, "#111827"],
      [false, "#ff0000"],
    ]);
    const last = line?.runs.at(-1);
    expect((line?.x ?? 0) + (last?.x ?? 0) + (last?.width ?? 0)).toBeCloseTo(54 + 200 - 7.2, 0);
  });

  it("anchors the text to the middle or bottom of the box", () => {
    const content = `<w:p>${run(t("x"))}</w:p>`;
    const top = lines(content)[0]?.y ?? 0;
    const middle = lines(content, '<wps:bodyPr anchor="ctr"/>')[0]?.y ?? 0;
    const bottom = lines(content, '<wps:bodyPr anchor="b"/>')[0]?.y ?? 0;
    expect(middle).toBeGreaterThan(top + 40);
    expect(bottom).toBeGreaterThan(middle + 40);
  });
});
