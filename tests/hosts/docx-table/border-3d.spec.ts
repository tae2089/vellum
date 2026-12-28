import { expect, type Locator, test } from "@playwright/test";
import { openDocx } from "./docx-open";

/** How many clearly light and clearly dark gray pixels the page has. */
const tones = (canvas: Locator) =>
  canvas.evaluate((element) => {
    const surface = element as HTMLCanvasElement;
    const data = surface.getContext("2d")?.getImageData(0, 0, surface.width, surface.height).data;
    const found = { light: 0, dark: 0 };
    for (let i = 0; data && i < data.length; i += 4) {
      const [r = 0, g = 0, b = 0] = [data[i], data[i + 1], data[i + 2]];
      if (Math.abs(r - g) > 4 || Math.abs(g - b) > 4) continue;
      if (r > 190 && r < 215) found.light++;
      if (r > 75 && r < 95) found.dark++;
    }
    return found;
  });

test("a DOCX outset page border has a light and a dark side #3724", async ({ page: p }) => {
  const sides = ["top", "left", "bottom", "right"]
    .map((s) => `<w:${s} w:val="outset" w:sz="48" w:color="808080"/>`)
    .join("");
  const canvas = await openDocx(
    p,
    `<w:p><w:r><w:t>입체 쪽 테두리</w:t></w:r></w:p><w:sectPr><w:pgBorders>${sides}</w:pgBorders></w:sectPr>`,
  );
  await expect.poll(async () => (await tones(canvas)).dark).toBeGreaterThan(500);
  expect((await tones(canvas)).light).toBeGreaterThan(500);
});

test("a DOCX outset paragraph border has a light and a dark side #3724", async ({ page: p }) => {
  const sides = ["top", "left", "bottom", "right"]
    .map((s) => `<w:${s} w:val="outset" w:sz="48" w:color="808080"/>`)
    .join("");
  const canvas = await openDocx(
    p,
    `<w:p><w:pPr><w:pBdr>${sides}</w:pBdr></w:pPr><w:r><w:t>입체 문단 테두리</w:t></w:r></w:p>`,
  );
  await expect.poll(async () => (await tones(canvas)).dark).toBeGreaterThan(200);
  expect((await tones(canvas)).light).toBeGreaterThan(200);
});
