import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { pixels, shape } from "./shape-fixture";

test("#2454 shape and slide background repeat bitmap tiles instead of stretching", async ({
  page,
}, info) => {
  const images = await page.evaluate(() =>
    [
      ["#c00000", "#0000cc"],
      ["#008700", "#ffff00"],
    ].map((colors) => {
      const c = document.createElement("canvas");
      c.width = c.height = 64;
      const ctx = c.getContext("2d");
      if (!ctx) throw new Error("No canvas");
      colors.forEach((color, i) => {
        ctx.fillStyle = color;
        ctx.fillRect(32 * i, 0, 32, 64);
      });
      return c.toDataURL().split(",")[1] ?? "";
    }),
  );
  const tiled = (id: string) =>
    `<a:blipFill><a:blip r:embed="${id}"/><a:tile sx="50000" sy="50000" algn="tl"/></a:blipFill>`;
  const canvas = await openSlide(
    page,
    shape(48, 48, tiled("shape"), "rect", 120, 82),
    {
      "ppt/media/bg.png": Buffer.from(images[0] ?? "", "base64"),
      "ppt/media/shape.png": Buffer.from(images[1] ?? "", "base64"),
      "ppt/slides/_rels/slide1.xml.rels": Buffer.from(
        '<Relationships><Relationship Id="bg" Target="../media/bg.png"/><Relationship Id="shape" Target="../media/shape.png"/></Relationships>',
      ),
    },
    `<p:bg><p:bgPr>${tiled("bg")}</p:bgPr></p:bg>`,
  );
  expect(
    await canvas.evaluate(pixels, [
      [6, 20],
      [18, 20],
      [30, 20],
      [54, 65],
      [66, 65],
      [78, 65],
    ]),
  ).toEqual([
    [192, 0, 0, 255],
    [0, 0, 204, 255],
    [192, 0, 0, 255],
    [0, 135, 0, 255],
    [255, 255, 0, 255],
    [0, 135, 0, 255],
  ]);
  await captureSlide(page, info, 2454);
});
