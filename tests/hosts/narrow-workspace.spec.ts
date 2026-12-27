import { expect, test } from "@playwright/test";
import { button } from "./edit-fixture";
import { officeSpread } from "./office-spreads";

test("narrow workspace keeps tabs, sidebar and Office documents usable #2388", async ({
  page: p,
}, info) => {
  await p.goto("/workspace.html");
  const tabs = p.locator('.tab-bar [role="tab"]');
  const viewport = p.locator("main.viewport");
  const first = p.locator('.page-slot[data-page="0"]');
  const canvas = first.locator("canvas").first();
  const fits = async () => {
    await expect
      .poll(async () => {
        const view = await viewport.boundingBox();
        const page = await canvas.boundingBox();
        return (
          !!view &&
          !!page &&
          page.width > 220 &&
          page.x >= view.x - 1 &&
          page.x + page.width <= view.x + view.width + 1
        );
      })
      .toBe(true);
  };
  const docs = ["docx", "xlsx", "pptx"] as const;
  const texts = ["Page 1", "1", "Slide 1"];
  for (const [i, ext] of docs.entries()) {
    if (i > 0) {
      await p.locator('[data-action="add-tab"]').click();
      await expect(p.locator(".empty-state")).toBeVisible();
    }
    await p.locator("#file-picker").setInputFiles(officeSpread(ext));
    await expect(first.locator(".text-layer")).toHaveText(texts[i]);
    await button(p, "Zoom in").click();
    await button(p, "Zoom in").click();
  }
  await p.setViewportSize({ width: 390, height: 844 });
  for (const tab of await tabs.all()) await expect(tab).toBeInViewport({ ratio: 1 });
  await expect(p.locator(".sidebar")).toBeHidden();
  await fits();
  await button(p, "Show Panel").click();
  await expect(p.locator(".sidebar")).toBeVisible();
  expect((await viewport.boundingBox())?.width).toBeGreaterThan(350);
  await button(p, "Hide Panel").click();
  for (const i of [0, 1, 2]) {
    await tabs.nth(i).click({ position: { x: 30, y: 10 } });
    await expect(first.locator(".text-layer")).toHaveText(texts[i]);
    await fits();
    await expect(p.locator(".sidebar")).toBeHidden();
  }
  if (process.env.VELLUM_EVIDENCE && ["wc", "wc-chromium"].includes(info.project.name))
    await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2388.png` });
  const width = (await canvas.boundingBox())?.width;
  await button(p, "Zoom in").click();
  await expect.poll(async () => (await canvas.boundingBox())?.width).toBeGreaterThan(width ?? 0);
});
