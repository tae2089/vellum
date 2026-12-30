import { expect, type Locator, type Page, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { buildTextPdf } from "../../scripts/perf-bench-fixtures.mjs";
import { annotate } from "../more-menu";

const layer = (viewer: Locator, page = 0) =>
  viewer.locator(`.annotation-layer[data-page="${page}"]`);

async function start(page: Page) {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await viewer.locator("#file-picker").setInputFiles({
    name: "keyboard-focus.pdf",
    mimeType: "application/pdf",
    buffer: buildTextPdf(4),
  });
  await expect(viewer.locator(".page-slot canvas").first()).toBeVisible();
  await annotate(viewer);
  await viewer.locator('button[data-tool="rectangle"]').focus();
  await page.keyboard.press("Enter");
  await expect(layer(viewer)).toBeFocused();

  await viewer.evaluate((element) => {
    const host = element as VellumViewerElement;
    const goToPage = host.goToPage.bind(host);
    let requestedPage: number | undefined;
    host.goToPage = (pageNumber) => {
      requestedPage = pageNumber;
    };
    host.addEventListener("release-keyboard-page", () => {
      if (requestedPage !== undefined) goToPage(requestedPage);
      requestedPage = undefined;
    });
  });
  await page.clock.install();
  return viewer;
}

async function release(viewer: Locator) {
  await viewer.evaluate((el) => el.dispatchEvent(new Event("release-keyboard-page")));
}

test("restores drawing focus after a delayed keyboard page turn #4227", async ({ page }) => {
  const viewer = await start(page);
  await page.keyboard.press("PageDown");
  await page.clock.runFor(1_250);
  await release(viewer);
  await expect(layer(viewer, 1)).toBeFocused();
  await expect(layer(viewer, 1).locator(".annotation-cursor")).toBeVisible();
});

test("only applies the latest pending keyboard turn #4227", async ({ page }) => {
  const viewer = await start(page);
  await page.keyboard.press("PageDown");
  await page.keyboard.press("PageDown");
  await release(viewer);
  await expect(layer(viewer, 2)).toBeFocused();
});

test("keeps focus on a control chosen while waiting for a page #4227", async ({ page }) => {
  const viewer = await start(page);
  await page.keyboard.press("PageDown");
  const tool = viewer.locator('button[data-tool="rectangle"]');
  await tool.focus();
  await expect(tool).toBeFocused();
  await release(viewer);
  await expect(layer(viewer, 1)).toHaveAttribute("tabindex", "0");
  await expect(tool).toBeFocused();
});

test("keeps focus on a control outside the viewer during page navigation #4227", async ({
  page,
}) => {
  const viewer = await start(page);
  await page.evaluate(() => {
    const button = document.createElement("button");
    button.textContent = "External control";
    document.body.prepend(button);
  });
  await page.keyboard.press("PageDown");
  const control = page.getByRole("button", { name: "External control" });
  await control.focus();
  await expect(control).toBeFocused();
  await release(viewer);
  await expect(layer(viewer, 1)).toHaveAttribute("tabindex", "0");
  await expect(control).toBeFocused();
});
