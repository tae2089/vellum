import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { emu, openFloats } from "./float-fixture";

test("#2596 DOCX text box with a link keeps its box", async ({ page: p }, info) => {
  const content =
    '<w:p><w:r><w:t xml:space="preserve">yellow </w:t></w:r><w:hyperlink r:id="l"><w:r><w:t>linkword</w:t></w:r></w:hyperlink></w:p>';
  const box = `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="${emu(200)}" cy="${emu(100)}"/><a:graphic><a:graphicData><wps:wsp><wps:spPr><a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="FFFF00"/></a:solidFill></wps:spPr><wps:txbx><w:txbxContent>${content}</w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  await openFloats(p, box, {
    "word/_rels/document.xml.rels":
      '<Relationships><Relationship Id="l" Type="hyperlink" Target="https://example.com/box" TargetMode="External"/></Relationships>',
  });
  const color = await p
    .locator('.page-slot[data-page="0"] canvas')
    .first()
    .evaluate((c: HTMLCanvasElement) =>
      Array.from(
        c.getContext("2d")?.getImageData((c.width * 154) / 595, (c.height * 120) / 842, 1, 1)
          .data ?? [],
      ).slice(0, 3),
    );
  expect(color).toEqual([255, 255, 0]);
  await expect(p.locator('.page-slot[data-page="0"] .text-layer')).toContainText("yellow linkword");
  await captureTable(p, info, 2596);
});
