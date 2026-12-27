import { expect, test } from "@playwright/test";
import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";

function workbook(sheet: string, files: Record<string, string>, image: Buffer) {
  const entries = {
    "xl/workbook.xml":
      '<workbook><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels":
      '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    "xl/worksheets/sheet1.xml": sheet,
    ...files,
  };
  return {
    name: "review.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: Buffer.from(
      buildStoredZip([
        ...Object.entries(entries).map(([name, body]) => ({
          name,
          data: new TextEncoder().encode(body),
        })),
        { name: "xl/media/pic.png", data: image },
      ]),
    ),
  };
}

const uri = "https://example.com/worksheet";
function pictures(image: Buffer) {
  const pic = (
    index: number,
    props = "",
    crop = "",
    effect = "",
    link = "",
  ) => `<xdr:absoluteAnchor>
 <xdr:pos x="${(12 + index * 100) * 9525}" y="95250"/><xdr:ext cx="762000" cy="762000"/>
 <xdr:pic><xdr:nvPicPr><xdr:cNvPr>${link}</xdr:cNvPr></xdr:nvPicPr>
 <xdr:blipFill><a:blip r:embed="p">${effect}</a:blip>${crop}</xdr:blipFill>
 <xdr:spPr>${props}</xdr:spPr></xdr:pic></xdr:absoluteAnchor>`;
  const objects = [
    pic(0, '<a:xfrm rot="5400000"/>'),
    pic(1, '<a:xfrm flipH="1"/>'),
    pic(2, "", '<a:srcRect l="50000" b="50000"/>'),
    pic(3, "", "", "<a:grayscl/>"),
    pic(4, '<a:ln w="76200"><a:solidFill><a:srgbClr val="FF00FF"/></a:solidFill></a:ln>'),
    pic(5, "", "", "", '<a:hlinkClick r:id="click"/>'),
  ].join("");
  return workbook(
    '<worksheet><sheetData><row r="9"><c r="H9"><v>1</v></c></row></sheetData><drawing r:id="d"/></worksheet>',
    {
      "xl/worksheets/_rels/sheet1.xml.rels":
        '<Relationships><Relationship Id="d" Target="../drawings/drawing1.xml"/></Relationships>',
      "xl/drawings/drawing1.xml": `<xdr:wsDr>${objects}</xdr:wsDr>`,
      "xl/drawings/_rels/drawing1.xml.rels": `<Relationships><Relationship Id="p" Target="../media/pic.png"/><Relationship Id="click" TargetMode="External" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${uri}"/></Relationships>`,
    },
    image,
  );
}
test("XLSX picture transforms, crop, grayscale, border and clickable link #2404", async ({
  page: p,
}, info) => {
  await p.goto("/");
  const png = await p.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 80;
    c.height = 80;
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("missing canvas");
    ["#ff0000", "#00ff00", "#0000ff", "#ffff00"].forEach((color, i) => {
      ctx.fillStyle = color;
      ctx.fillRect((i % 2) * 40, Math.floor(i / 2) * 40, 40, 40);
    });
    return c.toDataURL().split(",")[1];
  });
  await p.locator("#file-picker").setInputFiles(pictures(Buffer.from(png, "base64")));
  const link = p.locator(`.link-layer a[href="${uri}"]`);
  await expect(link).toBeVisible();
  const canvas = p.locator(".page-slot canvas").first();
  const box = await link.boundingBox();
  const samples = () =>
    canvas.evaluate((el, box) => {
      if (!(el instanceof HTMLCanvasElement) || !box) throw new Error("missing image");
      const ctx = el.getContext("2d");
      if (!ctx) throw new Error("missing context");
      const rect = el.getBoundingClientRect();
      const sample = (i: number, x = 20, y = 20) => {
        const dx = box.x - rect.x + (((i - 5) * 100 + x) * box.width) / 80;
        const dy = box.y - rect.y + (y * box.height) / 80;
        return Array.from(
          ctx.getImageData((dx * el.width) / rect.width, (dy * el.height) / rect.height, 1, 1).data,
        ).slice(0, 3);
      };
      return [sample(0), sample(1), sample(2, 60, 60), sample(3), sample(4, 1), sample(5)];
    }, box);
  await expect.poll(async () => (await samples())[5]).toEqual([255, 0, 0]);
  const [rot, flip, crop, gray, border] = await samples();
  expect(rot).toEqual([0, 0, 255]);
  expect(flip).toEqual([0, 255, 0]);
  expect(crop).toEqual([0, 255, 0]);
  expect(Math.max(...gray) - Math.min(...gray)).toBeLessThan(3);
  expect(border).toEqual([255, 0, 255]);
  const event = await p.evaluateHandle(() => ({
    clicked: new Promise<string>((resolve) =>
      window.addEventListener(
        "vellum-external-link",
        (e) => {
          e.preventDefault();
          resolve((e as CustomEvent).detail.uri);
        },
        { once: true, capture: true },
      ),
    ),
  }));
  await link.click();
  expect(await event.evaluate(({ clicked }) => clicked)).toBe(uri);
  if (process.env.VELLUM_EVIDENCE && info.project.name === "wc-chromium")
    await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2404.png` });
});
