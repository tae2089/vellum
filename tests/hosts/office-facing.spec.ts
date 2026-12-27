import { expect, test } from "@playwright/test";
import { button } from "./edit-fixture";
import { officeSpread } from "./office-spreads";

for (const ext of ["docx", "xlsx", "pptx"] as const) {
  test(`facing mode reveals the selected ${ext} page before scrolling resumes #2385`, async ({
    page: p,
  }, info) => {
    await p.setViewportSize({ width: 1142, height: 1232 });
    await p.goto("/");
    await p.locator("#file-picker").setInputFiles(officeSpread(ext));
    const target = ext === "pptx" ? 5 : 3;
    await expect(button(p, `Page ${target}`)).toBeVisible();
    await p.getByRole("combobox", { name: "View mode" }).selectOption({ label: "Facing" });
    await button(p, "Zoom in").click();
    await button(p, "Zoom in").click();
    const viewport = p.locator("main.viewport");
    const input = p.locator(".page-input");
    await expect
      .poll(() => viewport.evaluate((el) => el.scrollHeight > el.clientHeight))
      .toBe(true);
    await button(p, `Page ${target - 1}`).click();
    await expect(input).toHaveValue(String(target - 1));
    await expect.poll(() => viewport.evaluate((el) => el.scrollLeft)).toBeGreaterThan(900);
    if (ext === "xlsx")
      await viewport.evaluate((el) => {
        el.scrollLeft = el.scrollWidth;
      });
    if (ext === "docx") await button(p, "Next").click();
    else await button(p, `Page ${target}`).click();
    await expect(input).toHaveValue(String(target));
    const canvas = p.locator(`.page-slot[data-page="${target - 1}"] canvas`).first();
    const origin = await canvas.evaluate(async (el) => {
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
      const rect = el.getBoundingClientRect();
      const view = el.closest("main")?.getBoundingClientRect();
      if (!view) throw new Error("Missing viewport");
      return {
        x: rect.left - view.left,
        y: rect.top - view.top,
        width: view.width,
        height: view.height,
      };
    });
    expect(origin.x).toBeGreaterThanOrEqual(-1);
    expect(origin.x).toBeLessThan(origin.width);
    expect(origin.y).toBeGreaterThanOrEqual(-1);
    expect(origin.y).toBeLessThan(origin.height);
    if (
      process.env.VELLUM_EVIDENCE &&
      ["wc", "wc-chromium"].includes(info.project.name) &&
      ext === "pptx"
    ) {
      await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2385.png` });
    }
    await p.mouse.move(640, 720);
    await p.mouse.wheel(0, 60);
    await expect.poll(() => viewport.evaluate((el) => el.scrollLeft)).toBeLessThan(30);
    await expect(input).toHaveValue(String(target));
  });
}
