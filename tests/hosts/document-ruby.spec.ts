import { expect, test } from "@playwright/test";
import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";

function docx(body: string) {
  const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>`;
  return {
    name: "document.docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    buffer: Buffer.from(
      buildStoredZip([{ name: "word/document.xml", data: new TextEncoder().encode(xml) }]),
    ),
  };
}

test("DOCX ruby is centered above base text and uses a smaller font #2411", async ({
  page: p,
}, info) => {
  await p.addInitScript(() => {
    const paint = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
      if (["한자", "漢字", "다음"].includes(text)) {
        const width = this.measureText(text).width;
        const center = this.textAlign === "center" ? x : x + width / 2;
        const point = this.getTransform().transformPoint({ x: center, y });
        const data = JSON.parse(this.canvas.dataset.ruby ?? "{}");
        data[text] = {
          x: point.x,
          y: point.y,
          size: parseFloat(this.font.match(/([0-9.]+)px/)?.[1] ?? "0"),
        };
        this.canvas.dataset.ruby = JSON.stringify(data);
      }
      if (maxWidth === undefined) paint.call(this, text, x, y);
      else paint.call(this, text, x, y, maxWidth);
    };
  });
  const ruby = `<w:p><w:r><w:rPr><w:sz w:val="36"/></w:rPr><w:t>앞</w:t><w:ruby>
 <w:rubyPr><w:hps w:val="18"/></w:rubyPr>
 <w:rt><w:r><w:t>한자</w:t></w:r></w:rt>
 <w:rubyBase><w:r><w:t>漢字</w:t></w:r></w:rubyBase>
 </w:ruby><w:t>다음</w:t></w:r></w:p>`;
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles(docx(ruby));
  const canvas = p.locator(".page-slot canvas[data-ruby]").first();
  await expect(canvas).toBeVisible();
  const data = JSON.parse((await canvas.getAttribute("data-ruby")) ?? "{}");
  expect(data.한자.size).toBe(9);
  expect(data.漢字.size).toBe(18);
  expect(data.漢字.y - data.한자.y).toBeGreaterThan(12);
  expect(Math.abs(data.漢字.x - data.한자.x)).toBeLessThan(3);
  expect(data.다음.y).toBeCloseTo(data.漢字.y);
  await expect(p.locator(".text-layer")).toContainText("앞漢字다음");
  if (process.env.VELLUM_EVIDENCE && info.project.name === "wc-chromium")
    await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2411.png` });
});
