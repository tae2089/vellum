import { expect, test } from "@playwright/test";
import { captureTable, openTable, paragraph } from "../docx-table-fixture";

test("#2475 DOCX nested shape groups stay inside their group", async ({ page: p }, info) => {
  const emu = (pt: number) => pt * 12700;
  const xfrm = (x: number, y: number, w: number, h: number, child = "") =>
    `<a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/>${child}</a:xfrm>`;
  const space = (w: number) => `<a:chOff x="0" y="0"/><a:chExt cx="${w}" cy="${w}"/>`;
  const wsp = `<wps:wsp><wps:spPr>${xfrm(0, 0, 1000, 1000)}<a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></wps:spPr></wps:wsp>`;
  const nested = `<wpg:grpSp><wpg:grpSpPr>${xfrm(0, 0, emu(50), emu(50), space(1000))}</wpg:grpSpPr>${wsp}</wpg:grpSp>`;
  const drawing = `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="${emu(100)}" cy="${emu(100)}"/><a:graphic><a:graphicData><wpg:wgp><wpg:grpSpPr>${xfrm(0, 0, emu(100), emu(100), space(emu(100)))}</wpg:grpSpPr>${nested}</wpg:wgp></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  const canvas = await openTable(p, `${drawing}${paragraph("below")}`);
  const color = (x: number, y: number) =>
    canvas.evaluate(
      (c: HTMLCanvasElement, [px, py]) =>
        Array.from(
          c.getContext("2d")?.getImageData((c.width * px) / 595, (c.height * py) / 842, 1, 1)
            .data ?? [],
        ).slice(0, 3),
      [x, y],
    );
  expect(await color(80, 80)).toEqual([255, 0, 0]);
  // Outside the 100pt group the page stays white.
  expect(await color(300, 300)).toEqual([255, 255, 255]);
  await captureTable(p, info, 2475);
});
