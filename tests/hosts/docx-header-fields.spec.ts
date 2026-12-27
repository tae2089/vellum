import { expect, test } from "@playwright/test";
import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";
import { button, evidence } from "./edit-fixture";

const section =
  '<w:sectPr><w:headerReference w:type="default" r:id="rh"/><w:type w:val="nextPage"/></w:sectPr>';
const field = (name: string) =>
  `<w:fldSimple w:instr='${name}'><w:r><w:t>STALE</w:t></w:r></w:fldSimple>`;
const heading = (text: string) =>
  `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const files = {
  "word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${heading("Alpha")}<w:p><w:pPr><w:pageBreakBefore/>${section}</w:pPr><w:r><w:t>second</w:t></w:r></w:p>${heading("Beta")}${section}</w:body></w:document>`,
  "word/_rels/document.xml.rels":
    '<Relationships><Relationship Id="rh" Target="header1.xml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header"/></Relationships>',
  "word/header1.xml": `<w:hdr><w:p><w:r><w:t>HDR:</w:t></w:r>${["STYLEREF &quot;Heading 1&quot;", "SECTION", "SECTIONPAGES", "PAGE \\* ROMAN"].map(field).join("<w:r><w:t>|</w:t></w:r>")}</w:p></w:hdr>`,
};
test("DOCX headers resolve style, section and Roman fields per page #2427", async ({ page: p }) => {
  await p.addInitScript(() => {
    const paint = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, max) {
      if (text.startsWith("HDR:")) this.canvas.dataset.header = text;
      if (max === undefined) paint.call(this, text, x, y);
      else paint.call(this, text, x, y, max);
    };
  });
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles({
    name: "fields.docx",
    mimeType: "application/octet-stream",
    buffer: Buffer.from(
      buildStoredZip(
        Object.entries(files).map(([name, data]) => ({
          name,
          data: new TextEncoder().encode(data),
        })),
      ),
    ),
  });
  for (const [i, label] of ["Alpha|1|2|I", "Alpha|1|2|II", "Beta|2|1|III"].entries()) {
    await button(p, `Page ${i + 1}`).click();
    await expect(p.locator(`.page-slot[data-page="${i}"] canvas`).first()).toHaveAttribute(
      "data-header",
      `HDR:${label}`,
    );
  }
  await evidence(p, 2427);
});
