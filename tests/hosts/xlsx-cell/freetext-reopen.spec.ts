import { expect, test } from "@playwright/test";
import { annotate } from "../../more-menu";
import { button, form, openFile, save } from "../edit-fixture";
import { captureSheet } from "../xlsx-style-fixture";

test("#2537 a saved text box is drawn once after reopening", async ({ page: p }, info) => {
  await openFile(p, form);
  await annotate(p);
  await button(p, "Free Text").click();
  await p.locator(".note-input").fill("자유 텍스트 FREETEXT_1");
  await p
    .locator(".annotation-layer")
    .first()
    .click({ position: { x: 150, y: 300 } });
  const path = await save(p, info, "freetext.pdf");
  await openFile(p, path);
  const box = p.locator(".annot-freetext");
  await expect(box).toHaveText(/자유 텍스트/);
  await captureSheet(p, info, 2537);
  // With the annotation layer hidden, the page bitmap holds none of the text box.
  const area = await box.boundingBox();
  if (!area) throw new Error("no text box");
  await p
    .locator(".annotation-layer")
    .first()
    .evaluate((el: HTMLElement) => {
      el.style.visibility = "hidden";
    });
  const painted = await p.screenshot({ clip: area });
  const dark = await p.evaluate(async (data) => {
    const blob = await (await fetch(`data:image/png;base64,${data}`)).blob();
    const image = await createImageBitmap(blob);
    const context = new OffscreenCanvas(image.width, image.height).getContext("2d");
    context?.drawImage(image, 0, 0);
    const pixels = context?.getImageData(0, 0, image.width, image.height).data ?? [];
    return pixels.filter((v, i) => i % 4 === 0 && v < 180).length;
  }, painted.toString("base64"));
  expect(dark).toBe(0);
  // The thumbnail has no annotation layer, so it still paints the saved box.
  const thumbnail = p.locator("vellum-viewer canvas.thumb-canvas, vellum-viewer .thumbnail canvas");
  await expect
    .poll(() =>
      thumbnail.first().evaluate((c: HTMLCanvasElement) => {
        const data = c.getContext("2d")?.getImageData(0, 0, c.width, c.height).data ?? [];
        // The box sits below the form; only it is that low on the page.
        let ink = 0;
        for (let i = data.length * 0.4; i < data.length * 0.75; i += 4)
          if ((data[i] ?? 255) < 180) ink++;
        return ink;
      }),
    )
    .toBeGreaterThan(0);
});
