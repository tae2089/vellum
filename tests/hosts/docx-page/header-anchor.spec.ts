import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { emu, openFloats, spans } from "./float-fixture";

const picture = `<w:r><w:drawing><wp:anchor behindDoc="0"><wp:positionH relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionV><wp:extent cx="${emu(595)}" cy="${emu(842)}"/><wp:wrapNone/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="bg"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>`;

test("#2511 DOCX floating header picture stays behind the text", async ({ page: p }, info) => {
  await openFloats(
    p,
    '<w:p><w:r><w:t>Body text stays visible</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="rh"/></w:sectPr>',
    {
      "word/_rels/document.xml.rels":
        '<Relationships><Relationship Id="rh" Type="header" Target="header1.xml"/></Relationships>',
      "word/header1.xml": `<w:hdr><w:p>${picture}<w:r><w:t>Letterhead</w:t></w:r></w:p></w:hdr>`,
      "word/_rels/header1.xml.rels":
        '<Relationships><Relationship Id="bg" Type="image" Target="media/dot.png"/></Relationships>',
    },
  );
  const body = (await spans(p)).find((s) => s.text.startsWith("Body"));
  expect(body?.y).toBeLessThan(60);
  // Dark ink over the crimson background: the header and body text are painted above it.
  const dark = () =>
    p
      .locator('.page-slot[data-page="0"] canvas')
      .first()
      .evaluate((c: HTMLCanvasElement) => {
        const data = c.getContext("2d")?.getImageData(0, 0, c.width, c.height / 8).data ?? [];
        let count = 0;
        for (let i = 0; i < data.length; i += 4)
          if ((data[i] ?? 255) < 90 && (data[i + 2] ?? 255) < 90) count++;
        return count;
      });
  await expect.poll(dark).toBeGreaterThan(80);
  await captureTable(p, info, 2511);
});
