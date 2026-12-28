import { expect, test } from "@playwright/test";
import { viewerFontBytes } from "../../../packages/core/tests/xlsx-page/viewer-font-data";
import {
  fontManifest,
  viewerFontWorkbook,
  wideFont,
} from "../../../packages/core/tests/xlsx-page/viewer-font-fixture";
import { captureSheet } from "../xlsx-style-fixture";

test("an installed wide viewer font reserves space for the XLSX cell's painted lines #3481", async ({
  page,
}, info) => {
  await page.route("**/row-fonts/**", (r) =>
    r.request().url().endsWith("/fonts.json")
      ? r.fulfill({ json: fontManifest })
      : r.fulfill({ contentType: "font/ttf", body: Buffer.from(viewerFontBytes) }),
  );
  await page.addInitScript((family) => {
    const paint = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, max) {
      if (text === "다음 행") this.canvas.dataset.followingRow = String(y);
      if (/^i+(\s+i+)*$/.test(text) && this.font.includes(family)) {
        this.canvas.dataset.wrapLines = `${this.canvas.dataset.wrapLines ?? ""}${text}@${y};`;
      }
      if (max === undefined) paint.call(this, text, x, y);
      else paint.call(this, text, x, y, max);
    };
  }, wideFont);
  await page.goto("/");
  const viewer = page.locator("vellum-viewer").first();
  await viewer.evaluate((host) => host.setAttribute("custom-font-url", "/row-fonts"));
  await viewer.locator("#file-picker").setInputFiles({
    name: "font-height.xlsx",
    mimeType: "application/octet-stream",
    buffer: Buffer.from(viewerFontWorkbook()),
  });
  const canvas = viewer.locator('.page-slot[data-page="0"] canvas').first();
  await expect(canvas).toHaveAttribute("data-following-row", /^\d/);
  expect(
    await page.evaluate(
      (family) =>
        [...document.fonts].some((face) => face.family === family && face.status === "loaded"),
      wideFont,
    ),
  ).toBe(true);
  const row = Number(await canvas.getAttribute("data-following-row"));
  const baselines = ((await canvas.getAttribute("data-wrap-lines")) ?? "")
    .split(";")
    .flatMap((line) => {
      const baseline = Number(line.split("@")[1]);
      return baseline < row ? [baseline] : [];
    });
  expect(new Set(baselines).size).toBeGreaterThan(1);
  expect(row).toBeGreaterThan(100);
  await captureSheet(page, info, 3481);
});
