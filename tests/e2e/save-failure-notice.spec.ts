import { expect, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { buttons, openViewer } from "./pending-redaction-fixture";

test("a failed save stays visible until it is dismissed or saved again #4625", async ({ page }) => {
  const { viewer } = await openViewer(page, "save");
  const calls = await viewer.evaluateHandle((el) => {
    const host = el as VellumViewerElement;
    host.locale = "ko";
    const engine = host.getEngine();
    const save = engine.saveDocument.bind(engine);
    const state = { fail: true, saves: [] as unknown[] };
    engine.saveDocument = async (options) => {
      state.saves.push(options);
      if (state.fail) throw new Error("disk full");
      return save(options);
    };
    return state;
  });
  const banner = viewer.getByTestId("save-failure-banner");

  await viewer.locator(buttons.save).click();
  await expect(banner).toContainText("저장하지 못했어요. 편집한 내용은 이 화면에 그대로 있어요.");
  await expect(banner).toHaveAttribute("role", "alert");
  const danger = await banner.evaluate((el) => getComputedStyle(el).color);
  await expect(banner.getByRole("button", { name: "다시 저장" })).toHaveCSS("border-color", danger);
  await viewer.evaluate((el) => {
    (el as VellumViewerElement).locale = "en";
  });
  await expect(banner).toContainText("Couldn't save. Your edits are still here.");

  await banner.getByRole("button", { name: "Close" }).click();
  await expect(banner).toBeHidden();

  await viewer.locator(buttons.save).click();
  await expect(banner).toBeVisible();
  await calls.evaluate((state) => {
    state.fail = false;
  });
  const download = page.waitForEvent("download");
  await banner.getByRole("button", { name: "Save again" }).click();
  await download;
  await expect(banner).toBeHidden();
  const saves = await calls.evaluate((state) => state.saves);
  expect(saves).toHaveLength(3);
  expect(saves[2]).toEqual(saves[1]);
});

test("the notice fits a phone screen #4625", async ({ page }) => {
  const { viewer } = await openViewer(page, "save");
  await viewer.evaluate((el) => {
    const host = el as VellumViewerElement;
    host.getEngine().saveDocument = () => Promise.reject(new Error("disk full"));
  });
  await viewer.locator(buttons.save).click();
  const banner = viewer.getByTestId("save-failure-banner");
  await expect(banner).toBeVisible();
  await page.setViewportSize({ width: 360, height: 740 });
  for (const button of await banner.getByRole("button").all()) {
    await expect(button).toBeInViewport({ ratio: 1 });
  }
  expect(await banner.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});
