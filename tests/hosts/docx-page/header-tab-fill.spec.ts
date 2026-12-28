import { expect, test } from "@playwright/test";
import { openFloats } from "./float-fixture";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

test("#3409 DOCX header fills a tab gap with its leader", async ({ page: p }) => {
  await p.addInitScript(() => {
    const paint = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, max) {
      if (text.startsWith("....")) this.canvas.dataset.leader = "painted";
      if (max === undefined) paint.call(this, text, x, y);
      else paint.call(this, text, x, y, max);
    };
  });
  const header = `<w:hdr xmlns:w="${W}"><w:p><w:pPr><w:tabs><w:tab w:val="right" w:leader="dot" w:pos="8000"/></w:tabs></w:pPr><w:r><w:t>title</w:t><w:tab/><w:t>9</w:t></w:r></w:p></w:hdr>`;
  await openFloats(
    p,
    '<w:p><w:r><w:t>body</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="rh"/></w:sectPr>',
    {
      "word/_rels/document.xml.rels":
        '<Relationships><Relationship Id="rh" Target="header1.xml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header"/></Relationships>',
      "word/header1.xml": header,
    },
  );
  await expect(p.locator('.page-slot[data-page="0"] canvas').first()).toHaveAttribute(
    "data-leader",
    "painted",
  );
});
