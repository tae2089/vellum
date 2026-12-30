import path from "node:path";
import { expect, test } from "@playwright/test";
import type { VellumMediaViewerElement } from "../../packages/ui/src/components/media-viewer.js";

test("a reassigned media shortcut invokes its new handler once (#4135)", async ({ page }) => {
  await page.goto("/");
  const moduleUrl = `/@fs/${path.resolve("packages/ui/dist/components/media-viewer.js").replaceAll(path.sep, "/")}`;
  await page.evaluate(async (url) => {
    await import(url);
    const viewer = document.createElement("vellum-media-viewer") as VellumMediaViewerElement;
    viewer.dataset.testid = "media-shortcut-player";
    viewer.mediaType = "audio";
    viewer.duration = 60;
    viewer.style.cssText = "position:fixed;inset:70px 10% auto;z-index:10;background:white";
    viewer.hotkeys.register("first-bookmark", "m", () => viewer.seekTo(5));
    viewer.hotkeys.register("second-bookmark", "m", () => viewer.seekTo(15));
    viewer.hotkeys.register("current-bookmark", "x", () => viewer.seekTo(30));
    viewer.hotkeys.rebind("current-bookmark", "m");
    viewer.dataset.seekCount = "0";
    viewer.addEventListener("vellum-media-seek", () => {
      viewer.dataset.seekCount = String(Number(viewer.dataset.seekCount) + 1);
    });
    document.body.append(viewer);
  }, moduleUrl);

  const viewer = page.getByTestId("media-shortcut-player");
  await viewer.locator(".media-root").focus();
  await page.keyboard.press("m");
  await expect(viewer.locator('input[type="range"]')).toHaveValue("30");
  await expect(viewer).toHaveAttribute("data-seek-count", "1");
});
