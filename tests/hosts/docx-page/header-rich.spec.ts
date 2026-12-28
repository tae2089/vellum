import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { emu, openFloats } from "./float-fixture";

const run = (text: string, props = "") => `<w:r><w:rPr>${props}</w:rPr><w:t>${text}</w:t></w:r>`;
const logo = `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="${emu(100)}" cy="${emu(40)}"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="logo"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
const header = `<w:hdr>${logo}<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="16" w:color="00AA00"/></w:pBdr></w:pPr>${run("Title", '<w:b/><w:color w:val="FF0000"/><w:sz w:val="36"/>')}</w:p></w:hdr>`;

/** Pixels of the header area that are crimson (the logo), red (the title) and green. */
function inHeader(c: HTMLCanvasElement) {
  const data = c.getContext("2d")?.getImageData(0, 0, c.width, c.height / 6).data ?? [];
  const pixels = Array.from({ length: data.length / 4 }, (_, i) =>
    [0, 1, 2].map((k) => data[i * 4 + k] ?? 0),
  );
  const count = (match: (rgb: number[]) => boolean) => pixels.filter(match).length;
  return {
    logo: count(([r, g]) => r === 220 && g === 20),
    red: count(([r = 0, g = 0, b = 0]) => r > 230 && g < 40 && b < 40),
    green: count(([r = 0, g = 0]) => g > 140 && r < 60),
  };
}

test("#2511 DOCX headers show pictures, formatting and borders", async ({ page: p }, info) => {
  await openFloats(
    p,
    '<w:p><w:r><w:t>body</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="rh"/></w:sectPr>',
    {
      "word/_rels/document.xml.rels":
        '<Relationships><Relationship Id="rh" Type="header" Target="header1.xml"/></Relationships>',
      "word/header1.xml": header,
      "word/_rels/header1.xml.rels":
        '<Relationships><Relationship Id="logo" Type="image" Target="media/dot.png"/></Relationships>',
    },
  );
  const colors = () => p.locator('.page-slot[data-page="0"] canvas').first().evaluate(inHeader);
  await expect.poll(async () => (await colors()).logo).toBeGreaterThan(1000);
  const found = await colors();
  expect(found.red).toBeGreaterThan(20);
  expect(found.green).toBeGreaterThan(200);
  await expect(p.locator('.page-slot[data-page="0"] .text-layer')).toContainText("Title");
  await captureTable(p, info, 2511);
});
