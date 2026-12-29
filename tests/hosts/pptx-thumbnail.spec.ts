import { expect, test } from "@playwright/test";
import { chooseTheme } from "../more-menu";
import { button } from "./edit-fixture";
import { numberedDeck } from "./pptx-deck";

test("PPTX fifth thumbnail matches slide 5 after rotation and dark mode #2383", async ({
  page: p,
}, info) => {
  // Check what was painted, not just the page number assigned to the canvas.
  await p.addInitScript(() => {
    const paint = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
      if (this.canvas.classList.contains("thumb-canvas")) {
        this.canvas.dataset.drawnText = text;
        this.canvas.dataset.drawnSize = `${this.canvas.width}x${this.canvas.height}`;
      }
      if (maxWidth === undefined) paint.call(this, text, x, y);
      else paint.call(this, text, x, y, maxWidth);
    };
  });
  await p.setViewportSize({ width: 1082, height: 1225 });
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles(numberedDeck());
  const last = button(p, "Page 5");
  const thumbnail = last.locator("canvas");
  for (const rotated of [false, true]) {
    if (rotated) {
      await button(p, "Rotate").click();
      await chooseTheme(p, "dark");
    }
    await last.scrollIntoViewIfNeeded();
    await expect(thumbnail).toHaveAttribute("data-rendered-page", "4");
    await expect(thumbnail).toHaveAttribute("data-drawn-size", rotated ? "79x140" : "140x79");
    await expect(thumbnail).toHaveAttribute("data-drawn-text", "슬라이드 5 제목");
    if (!rotated) await last.click();
    await expect(p.getByText("슬라이드 5 제목", { exact: true })).toBeAttached();
    if (process.env.VELLUM_EVIDENCE && info.project.name === "wc-chromium" && !rotated) {
      await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2383.png` });
    }
  }
});
