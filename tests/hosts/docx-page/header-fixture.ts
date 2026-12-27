import { expect, type Page } from "@playwright/test";
import { buildStoredZip } from "../../../packages/core/src/adapters/docx/docx-serializer.js";
import { button } from "../edit-fixture";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
export const field = (name: string) =>
  `<w:fldSimple w:instr='${name}'><w:r><w:t>STALE</w:t></w:r></w:fldSimple>`;

/** Opens a DOCX whose sections share one header, and records each header line a canvas paints. */
export async function openWithHeader(p: Page, body: string, header: string) {
  await p.addInitScript(() => {
    const paint = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, max) {
      if (text.startsWith("HDR:")) this.canvas.dataset.header = text;
      if (max === undefined) paint.call(this, text, x, y);
      else paint.call(this, text, x, y, max);
    };
  });
  const files = {
    "word/document.xml": `<w:document xmlns:w="${W}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}</w:body></w:document>`,
    "word/_rels/document.xml.rels":
      '<Relationships><Relationship Id="rh" Target="header1.xml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header"/></Relationships>',
    "word/header1.xml": `<w:hdr xmlns:w="${W}"><w:p><w:r><w:t>HDR:</w:t></w:r>${header}</w:p></w:hdr>`,
  };
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles({
    name: "header.docx",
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
}

export async function expectHeader(p: Page, page: number, text: string) {
  await button(p, `Page ${page + 1}`).click();
  await expect(p.locator(`.page-slot[data-page="${page}"] canvas`).first()).toHaveAttribute(
    "data-header",
    text,
  );
}
