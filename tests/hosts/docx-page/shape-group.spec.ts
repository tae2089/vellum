import { expect, test } from "@playwright/test";
import { captureTable, openTable } from "../docx-table-fixture";

test("#2475 DOCX shape groups show every shape", async ({ page: p }, info) => {
  const emu = (pt: number) => pt * 12700;
  const xfrm = (x: number, extra = "", w = 100) =>
    `<a:xfrm><a:off x="${emu(x)}" y="0"/><a:ext cx="${emu(w)}" cy="${emu(100)}"/>${extra}</a:xfrm>`;
  const wsp = (prst: string, x: number, color: string) =>
    `<wps:wsp><wps:spPr>${xfrm(x)}<a:prstGeom prst="${prst}"/><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></wps:spPr></wps:wsp>`;
  const child = `<a:chOff x="0" y="0"/><a:chExt cx="${emu(300)}" cy="${emu(100)}"/>`;
  const canvas = await openTable(
    p,
    `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="${emu(300)}" cy="${emu(100)}"/><a:graphic><a:graphicData><wpg:wgp><wpg:grpSpPr>${xfrm(0, child, 300)}</wpg:grpSpPr>${wsp("rect", 0, "FF0000")}${wsp("ellipse", 200, "0000FF")}</wpg:wgp></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`,
  );
  const at = (x: number) =>
    canvas.evaluate((c: HTMLCanvasElement, px) => {
      const d = c
        .getContext("2d")
        ?.getImageData((c.width * px) / 595, (c.height * 104) / 842, 1, 1);
      return Array.from(d?.data ?? []).slice(0, 3);
    }, x);
  expect(await at(104)).toEqual([255, 0, 0]);
  expect(await at(304)).toEqual([0, 0, 255]);
  await captureTable(p, info, 2475);
});
