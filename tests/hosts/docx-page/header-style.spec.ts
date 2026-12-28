import { expect, test } from "@playwright/test";
import { openFloats } from "./float-fixture";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

test("#3423 DOCX header takes the run formatting of its paragraph style", async ({ page: p }) => {
  await p.addInitScript(() => {
    const paint = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, max) {
      if (text === "TITLE" || text === "1") this.canvas.dataset[`f${text}`] = this.font;
      if (max === undefined) paint.call(this, text, x, y);
      else paint.call(this, text, x, y, max);
    };
  });
  const header = `<w:hdr xmlns:w="${W}"><w:p><w:pPr><w:pStyle w:val="Header"/></w:pPr><w:r><w:t xml:space="preserve">TITLE</w:t></w:r><w:fldSimple w:instr="PAGE"><w:r><w:t>9</w:t></w:r></w:fldSimple></w:p></w:hdr>`;
  await openFloats(
    p,
    '<w:p><w:r><w:t>body</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="rh"/></w:sectPr>',
    {
      "word/_rels/document.xml.rels":
        '<Relationships><Relationship Id="rh" Target="header1.xml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header"/></Relationships>',
      "word/header1.xml": header,
      "word/styles.xml": `<w:styles xmlns:w="${W}"><w:style w:type="paragraph" w:styleId="Header"><w:rPr><w:b/><w:color w:val="FF0000"/><w:sz w:val="32"/></w:rPr></w:style></w:styles>`,
    },
  );
  const canvas = p.locator('.page-slot[data-page="0"] canvas').first();
  await expect(canvas).toHaveAttribute("data-f-t-i-t-l-e", /(?:bold|700) 16px/);
  await expect(canvas).toHaveAttribute("data-f1", /(?:bold|700) 16px/);
});
