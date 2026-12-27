import { expect, test } from "@playwright/test";
import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";
import { button, evidence } from "./edit-fixture";

const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:r><w:t>First</w:t><w:br/><w:t>Second</w:t></w:r></w:p>
<w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:r><w:t>New page</w:t></w:r></w:p>
<w:sectPr><w:lnNumType w:countBy="1" w:restart="newPage"/></w:sectPr>
</w:body></w:document>`;
test("DOCX left margin line numbering restarts on page two #2428", async ({ page: p }) => {
  await p.addInitScript(() => {
    const paint = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, max) {
      if (/^\d+$/.test(text) && x < 72) {
        const lines = JSON.parse(this.canvas.dataset.lines ?? "{}");
        lines[y] = text;
        this.canvas.dataset.lines = JSON.stringify(lines);
        this.canvas.dataset.lineNumbers = Object.values(lines).join("");
      }
      if (max === undefined) paint.call(this, text, x, y);
      else paint.call(this, text, x, y, max);
    };
  });
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles({
    name: "lines.docx",
    mimeType: "application/octet-stream",
    buffer: Buffer.from(
      buildStoredZip([{ name: "word/document.xml", data: new TextEncoder().encode(xml) }]),
    ),
  });
  for (const [i, label] of ["12", "1"].entries()) {
    await button(p, `Page ${i + 1}`).click();
    await expect(p.locator(`.page-slot[data-page="${i}"] canvas`).first()).toHaveAttribute(
      "data-line-numbers",
      label,
    );
    if (!i) await evidence(p, 2428);
  }
});
