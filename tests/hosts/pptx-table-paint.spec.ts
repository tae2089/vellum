import { expect, test } from "@playwright/test";
import { captureSlide, cell, fill, openSlide, row, table } from "./pptx-table-fixture";

test("PPTX cell diagonals, picture and gradient fills, and dash gaps #2440", async ({
  page: p,
}, info) => {
  const image = await p.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 4;
    c.height = 4;
    const ctx = c.getContext("2d");
    if (!ctx) return "";
    ctx.fillStyle = "#00ff00";
    ctx.fillRect(0, 0, 4, 4);
    return c.toDataURL().split(",")[1];
  });
  const files = {
    "ppt/slides/_rels/slide1.xml.rels": Buffer.from(
      '<Relationships><Relationship Id="rPic" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/fill.png"/></Relationships>',
    ),
    "ppt/media/fill.png": Buffer.from(image, "base64"),
  };
  const diag = `<a:lnTlToBr w="38100">${fill("FF0000")}</a:lnTlToBr><a:lnBlToTr w="38100">${fill("0000FF")}</a:lnBlToTr>`;
  const pic =
    '<a:blipFill><a:blip r:embed="rPic"/><a:stretch><a:fillRect/></a:stretch></a:blipFill>';
  const grad =
    '<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs><a:gs pos="100000"><a:srgbClr val="0000FF"/></a:gs></a:gsLst><a:lin ang="0"/></a:gradFill>';
  const dash = `<a:lnL w="38100">${fill("FF0000")}<a:prstDash val="dash"/></a:lnL>`;
  const body = row([diag, pic, grad, dash].map((v) => cell("", v)).join(""), 80);
  const canvas = await openSlide(p, table(body, [120, 120, 120, 120], 80), files);
  await captureSlide(p, info, 2440);
  const result = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("No canvas");
    const s = c.width / 720;
    const pixel = (x: number, y: number) => ctx.getImageData(x * s, y * s, 1, 1).data;
    const diff = (x: number, y: number) => pixel(x, y)[0] - pixel(x, y)[2];
    const marks = Array.from({ length: 76 }, (_, i) => diff(400, 42 + i) > 150);
    return {
      diag: [diff(70, 60), diff(70, 100)],
      green: Array.from(pixel(220, 80).slice(0, 3)),
      grad: [diff(295, 80), diff(385, 80)],
      dashes: marks.filter(Boolean).length,
    };
  });
  expect(result.diag[0]).toBeGreaterThan(160);
  expect(result.diag[1]).toBeLessThan(-160);
  expect(result.green).toEqual([0, 255, 0]);
  expect(result.grad[0]).toBeGreaterThan(120);
  expect(result.grad[1]).toBeLessThan(-120);
  expect(result.dashes).toBeGreaterThan(10);
  expect(result.dashes).toBeLessThan(70);
});
