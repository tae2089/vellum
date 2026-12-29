import { readFile } from "node:fs/promises";
import { expect, type Locator, test } from "@playwright/test";
import { annotate, openComments, pressMore } from "../more-menu";
import { evidence, openSample } from "./issue-viewer";

async function download(v: Locator, action: string, path: string) {
  const [d] = await Promise.all([
    v.page().waitForEvent("download"),
    action === "save-pdf" ? v.locator('[data-action="save-pdf"]').click() : pressMore(v, action),
  ]);
  await d.saveAs(path);
  return path;
}
async function reopen(v: Locator, path: string) {
  await v.page().reload();
  await v.locator("#file-picker").setInputFiles(path);
  await expect(v.locator(".doc-title")).toBeVisible();
  await openComments(v);
}
test("watermark stays filterable and exports as watermark #2267", async ({ page }, info) => {
  const v = await openSample(page);
  await pressMore(v, "add-watermark");
  await v.locator(".watermark-dialog button[type=submit]").click();
  await annotate(v);
  await expect(v.locator("[data-action=undo]")).toBeEnabled();
  await reopen(v, await download(v, "save-pdf", info.outputPath("wm.pdf")));
  await expect(v.locator(".review-type-badge")).toHaveText("Watermark");
  const xml = await readFile(await download(v, "export-xfdf", info.outputPath("wm.xfdf")), "utf8");
  expect(xml).toContain("<watermark ");
  await v.locator("[data-filter=type]").selectOption("watermark");
  await expect(v.locator(".review-item")).toHaveCount(1);
  await evidence(page, 2267);
});
test("image signature survives regular save, XFDF and flatten #2268", async ({ page }, info) => {
  const v = await openSample(page);
  const png = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 96;
    c.height = 60;
    const ctx = c.getContext("2d");
    if (!ctx) throw Error("missing canvas");
    ctx.fillStyle = "#119944";
    ctx.fillRect(8, 10, 80, 38);
    return c.toDataURL().split(",")[1];
  });
  await annotate(v);
  await v.locator("button[data-tool=signature]").click();
  await v.locator("#sig-image-picker").setInputFiles({
    name: "image.png",
    mimeType: "image/png",
    buffer: Buffer.from(png, "base64"),
  });
  await v.locator("[data-sig-action=apply]").click();
  await v.locator('.annotation-layer[data-page="0"]').click({ position: { x: 175, y: 240 } });
  const image = v.locator(".annot-signature-img");
  await expect(image).toBeVisible();
  const original = await image.getAttribute("src");
  await reopen(v, await download(v, "save-pdf", info.outputPath("image.pdf")));
  await expect(v.locator(".review-type-badge")).toHaveText("Signature");
  await expect(image).toHaveAttribute("src", original ?? "");
  const xml = await readFile(
    await download(v, "export-xfdf", info.outputPath("image.xfdf")),
    "utf8",
  );
  expect(xml).toContain("<imagedata>");
  await reopen(v, await download(v, "flatten-pdf", info.outputPath("flat.pdf")));
  const canvas = v.locator('.page-slot[data-page="0"] canvas').first();
  await expect
    .poll(() =>
      canvas.evaluate((c: HTMLCanvasElement) => {
        const d = c.getContext("2d")?.getImageData(0, 0, c.width, c.height).data;
        let count = 0;
        if (d)
          for (let i = 0; i < d.length; i += 4)
            if (d[i + 1] > 120 && d[i] < 50 && d[i + 2] < 100) count++;
        return count;
      }),
    )
    .toBeGreaterThan(100);
  await evidence(page, 2268);
});
