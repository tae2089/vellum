import { expect, type Page, test } from "@playwright/test";
import { pressFlatten } from "../more-menu";
import { evidence, openSample } from "./issue-viewer";

async function flatten(page: Page, path: string, checked: boolean, text: string) {
  const v = await openSample(page, "acroform-sample");
  const name = v.locator("[data-field-name=applicant_name]");
  await name.fill(text);
  await name.press("Tab");
  await v.locator("[data-field-name=agree_terms]").setChecked(checked);
  const [download] = await Promise.all([page.waitForEvent("download"), pressFlatten(v)]);
  await download.saveAs(path);
  await page.reload();
  await v.locator("#file-picker").setInputFiles(path);
  const canvas = v.locator('.page-slot[data-page="0"] canvas').first();
  await expect(canvas).toHaveJSProperty("width", 612);
  await expect.poll(() => dark(canvas, 52, 65, 330, 33)).toBeGreaterThan(20);
  await expect(name).toHaveCount(0);
  return canvas;
}
function dark(
  canvas: import("@playwright/test").Locator,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  return canvas.evaluate(
    (e: HTMLCanvasElement, [x, y, w, h]) => {
      const pixels = e.getContext("2d")?.getImageData(x, y, w, h).data;
      let n = 0;
      if (pixels)
        for (let i = 0; i < pixels.length; i += 4) if (pixels[i] < 100 && pixels[i + 3] > 200) n++;
      return n;
    },
    [x, y, w, h],
  );
}
test("flattened checkbox shows the chosen value #2265", async ({ page }, info) => {
  const off = await flatten(page, info.outputPath("off.pdf"), false, "QA");
  const blank = await dark(off, 59, 211, 18, 18);
  const on = await flatten(page, info.outputPath("on.pdf"), true, "QA");
  expect(await dark(on, 59, 211, 18, 18)).toBeGreaterThan(blank + 8);
  await evidence(page, 2265);
});
test("flattened Korean name has visible ink in the gap between Latin and digits #2266", async ({
  page,
}, info) => {
  const canvas = await flatten(page, info.outputPath("name.pdf"), false, "Vue 이름 456");
  expect(await dark(canvas, 94, 166, 20, 32)).toBeGreaterThan(12);
  expect(await dark(canvas, 54, 206, 28, 28)).toBeGreaterThan(15);
  await evidence(page, 2266);
});
