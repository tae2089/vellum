import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { pixels, shape } from "./shape-fixture";

function withDensity(jpeg: Buffer, dpi: number) {
  const jfif = Buffer.from([
    0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 1, 0, 0, 0, 0, 0, 0,
  ]);
  jfif.writeUInt16BE(dpi, 12);
  jfif.writeUInt16BE(dpi, 14);
  const hasJfif = jpeg[2] === 0xff && jpeg[3] === 0xe0 && jpeg.toString("ascii", 6, 10) === "JFIF";
  const originalBody = hasJfif ? 4 + jpeg.readUInt16BE(4) : 2;
  return Buffer.concat([jpeg.subarray(0, 2), jfif, jpeg.subarray(originalBody)]);
}

test("#3740 a denser JPEG repeats twice as often as the same JPEG at 96 DPI", async ({
  page,
}, info) => {
  const jpeg = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = c.height = 96;
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("No canvas context");
    ctx.fillStyle = "#104FAD";
    ctx.fillRect(0, 0, 48, 96);
    ctx.fillStyle = "#D34318";
    ctx.fillRect(48, 0, 48, 96);
    return c.toDataURL("image/jpeg", 1).split(",")[1] ?? "";
  });
  const content = Buffer.from(jpeg, "base64");
  const tiled = (id: string) =>
    `<a:blipFill><a:blip r:embed="${id}"/><a:tile algn="tl"/></a:blipFill>`;
  const canvas = await openSlide(
    page,
    shape(40, 40, tiled("dense"), "rect", 144, 144) +
      shape(240, 40, tiled("normal"), "rect", 144, 144),
    {
      "ppt/media/dense.jpg": withDensity(content, 192),
      "ppt/media/ordinary.jpg": withDensity(content, 96),
      "ppt/slides/_rels/slide1.xml.rels": Buffer.from(
        '<Relationships><Relationship Id="dense" Target="../media/dense.jpg"/><Relationship Id="normal" Target="../media/ordinary.jpg"/></Relationships>',
      ),
    },
  );
  const samples = await canvas.evaluate(pixels, [
    [49, 55],
    [67, 55],
    [85, 55],
    [103, 55],
    [249, 55],
    [267, 55],
    [285, 55],
    [303, 55],
  ]);
  expect(samples.map(([red, , blue]) => (red ?? 0) > (blue ?? 0))).toEqual([
    false,
    true,
    false,
    true,
    false,
    false,
    true,
    true,
  ]);
  await captureSlide(page, info, 3740);
});
