import { expect, test } from "@playwright/test";
import { drawingDocument, inlineDrawing, picture } from "./document-drawing";

test("DOCX applies picture transforms, crop, outline, grayscale and opacity #2430", async ({
  page: p,
}, info) => {
  await p.goto("/");
  const xml = [
    picture('<a:xfrm rot="5400000"/>'),
    picture('<a:xfrm flipH="1"/>'),
    picture("", '<a:srcRect l="50000"/>'),
    picture('<a:ln w="101600"><a:solidFill><a:srgbClr val="FF00FF"/></a:solidFill></a:ln>'),
    picture("", "", "<a:grayscl/>"),
    picture("", "", '<a:alphaModFix amt="30000"/>'),
  ]
    .map(
      (pic) =>
        `<w:p><w:pPr><w:spacing w:after="160"/></w:pPr><w:r>${inlineDrawing(pic)}</w:r></w:p>`,
    )
    .join("");
  await p.locator("#file-picker").setInputFiles(await drawingDocument(p, xml));
  const canvas = p.locator(".page-slot canvas").first();
  await expect
    .poll(() =>
      canvas.evaluate((el) => {
        if (!(el instanceof HTMLCanvasElement)) return [];
        const ctx = el.getContext("2d");
        if (!ctx) return [];
        const pixels = ctx.getImageData(0, 0, el.width, el.height).data;
        const start = pixels.findIndex(
          (value, i) => i % 4 !== 3 && value < 100 && pixels[i - (i % 4) + 3] === 255,
        );
        if (start < 0) return [];
        const origin = Math.floor(start / 4);
        const scale = el.width / (11906 / 20);
        const sample = (n: number, x = 12) => {
          const i =
            4 * (origin + Math.round(scale * x) + Math.round(scale * (n * 62 + 12)) * el.width);
          return Array.from(pixels.slice(i, i + 3));
        };
        const gray = sample(4),
          alpha = sample(5);
        return [
          sample(0),
          sample(1),
          sample(2),
          sample(3, 1),
          Math.max(...gray) - Math.min(...gray) < 3 && gray[0] > 20 && gray[0] < 120,
          alpha[0] === 255 && Math.abs(alpha[1] - 179) < 3 && alpha[1] === alpha[2],
        ];
      }),
    )
    .toEqual([[0, 0, 255], [0, 255, 0], [0, 255, 0], [255, 0, 255], true, true]);
  if (process.env.VELLUM_EVIDENCE && info.project.name === "wc-chromium")
    await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2430.png` });
});
