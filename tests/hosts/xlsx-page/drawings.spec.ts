import { expect, type Page, test } from "@playwright/test";
import { buildStoredZip } from "../../../packages/core/src/adapters/docx/docx-serializer.js";
import { captureSheet } from "../xlsx-style-fixture";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
  "base64",
);
const anchor = (x: number, object: string) =>
  `<xdr:absoluteAnchor><xdr:pos x="${x * 9525}" y="381000"/><xdr:ext cx="762000" cy="571500"/>${object}</xdr:absoluteAnchor>`;
const shape = (brush: string, nv = "") =>
  `<xdr:sp><xdr:nvSpPr><xdr:cNvPr ${nv}/></xdr:nvSpPr><xdr:spPr><a:prstGeom prst="rect"/>${brush}</xdr:spPr></xdr:sp>`;
const fill = (rgb: string) => `<a:solidFill><a:srgbClr val="${rgb}"/></a:solidFill>`;

async function openDrawing(p: Page, drawing: string, rels = "") {
  const parts = {
    "xl/workbook.xml":
      '<workbook><sheets><sheet name="Drawings" sheetId="1" r:id="s"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels":
      '<Relationships><Relationship Id="s" Target="worksheets/sheet1.xml"/></Relationships>',
    "xl/worksheets/sheet1.xml":
      '<worksheet><sheetData><row r="9"><c r="G9"><v>1</v></c></row></sheetData><drawing r:id="d"/></worksheet>',
    "xl/worksheets/_rels/sheet1.xml.rels":
      '<Relationships><Relationship Id="d" Target="../drawings/drawing1.xml"/></Relationships>',
    "xl/drawings/drawing1.xml": `<xdr:wsDr>${drawing}</xdr:wsDr>`,
    "xl/drawings/_rels/drawing1.xml.rels": `<Relationships><Relationship Id="img" Target="../media/red.png"/>${rels}</Relationships>`,
  };
  const buffer = Buffer.from(
    buildStoredZip([
      ...Object.entries(parts).map(([name, data]) => ({
        name,
        data: new TextEncoder().encode(data),
      })),
      { name: "xl/media/red.png", data: png },
    ]),
  );
  await p.goto("/");
  await p
    .locator("#file-picker")
    .setInputFiles({ name: "drawings.xlsx", mimeType: "application/octet-stream", buffer });
  return p.locator(".viewport canvas").first();
}

test("hidden shapes, pictures and group children leave the worksheet unpainted #2827", async ({
  page: p,
}, info) => {
  const picture =
    '<xdr:pic><xdr:nvPicPr><xdr:cNvPr hidden="1"/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="img"/></xdr:blipFill></xdr:pic>';
  const group = `<xdr:grpSp><xdr:nvGrpSpPr><xdr:cNvPr hidden="true"/></xdr:nvGrpSpPr>${shape(fill("FF0000"))}</xdr:grpSp>`;
  const drawing =
    anchor(30, shape(fill("00BB00"))) +
    anchor(135, shape(fill("FF0000"), 'hidden="1"')) +
    anchor(240, picture) +
    anchor(345, group);
  const canvas = await openDrawing(p, drawing);
  const colors = () =>
    canvas.evaluate((element: HTMLCanvasElement) => {
      const rgba = element.getContext("2d")?.getImageData(0, 0, element.width, element.height).data;
      let red = 0;
      let green = 0;
      for (let i = 0; rgba && i < rgba.length; i += 4) {
        if (rgba[i] > 180 && rgba[i + 1] < 80 && rgba[i + 2] < 80) red++;
        if (rgba[i] < 80 && rgba[i + 1] > 120 && rgba[i + 2] < 80) green++;
      }
      return { red, green };
    });
  await expect.poll(async () => (await colors()).green).toBeGreaterThan(100);
  expect((await colors()).red).toBe(0);
  await captureSheet(p, info, 2827);
});

test("a no-fill shape paints its colored outline without painting its interior #2602", async ({
  page: p,
}, info) => {
  const canvas = await openDrawing(
    p,
    anchor(30, shape(`<a:noFill/><a:ln w="28575">${fill("DD0022")}</a:ln>`)),
  );
  const measure = () =>
    canvas.evaluate((element: HTMLCanvasElement) => {
      const ctx = element.getContext("2d");
      if (!ctx || !element.width || !element.height) return { outline: 0, redCenter: false };
      const isRed = (rgba: Uint8ClampedArray, offset: number) =>
        rgba[offset] > rgba[offset + 1] + 40 && rgba[offset] > rgba[offset + 2] + 40;
      const pixels = ctx.getImageData(0, 0, element.width, element.height).data;
      let outline = 0,
        left = element.width,
        right = 0,
        top = element.height,
        bottom = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (!isRed(pixels, i)) continue;
        const x = (i / 4) % element.width;
        const y = Math.floor(i / 4 / element.width);
        outline++;
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
      const center = ctx.getImageData(
        Math.floor((left + right) / 2),
        Math.floor((top + bottom) / 2),
        1,
        1,
      ).data;
      return { outline, redCenter: isRed(center, 0) };
    });
  await expect.poll(async () => (await measure()).outline).toBeGreaterThan(40);
  expect((await measure()).redCenter).toBe(false);
  await captureSheet(p, info, 2602);
});

test("clicking a worksheet shape follows its drawing hyperlink #2604", async ({
  page: p,
}, info) => {
  const url = "https://example.test/shape";
  await p.addInitScript(() => {
    document.addEventListener("vellum-external-link", (event) => {
      event.preventDefault();
      document.body.dataset.openedLink = (event as CustomEvent<{ uri: string }>).detail.uri;
    });
  });
  const linked = shape(fill("2277CC")).replace(
    "<xdr:cNvPr />",
    '<xdr:cNvPr><a:hlinkClick r:id="link"/></xdr:cNvPr>',
  );
  await openDrawing(
    p,
    anchor(30, linked),
    `<Relationship Id="link" TargetMode="External" Target="${url}"/>`,
  );
  const link = p.getByRole("link", { name: url });
  await expect(link).toHaveAttribute("href", url);
  await link.click();
  await expect(p.locator("body")).toHaveAttribute("data-opened-link", url);
  await captureSheet(p, info, 2604);
});
