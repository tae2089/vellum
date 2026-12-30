import path from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { replaceDocument } from "./replace-document";

const PDF = path.resolve("tests/fixtures/korean-sample.pdf");

async function expectPage(viewer: Locator, number: number) {
  await expect(viewer.locator(".page-input")).toHaveValue(String(number));
  const slot = viewer.locator(".viewport.view-single .page-slot");
  await expect(slot).toHaveCount(1);
  await expect(slot).toHaveAttribute("data-page", String(number - 1));
  await expect(slot.locator("canvas")).toBeVisible();
}

async function expectZoom(viewer: Locator, percent: number) {
  await expect(
    viewer.locator(".viewer-dock").getByText(`${percent}%`, { exact: true }),
  ).toBeVisible();
}

async function openSinglePage(page: Page) {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();
  await replaceDocument(viewer, PDF);
  await viewer.locator('[data-view-mode="single"]').click();
  await expectPage(viewer, 1);
  await expectZoom(viewer, 100);
  return viewer;
}

for (const modifier of ["Control", "Meta"]) {
  test(`single-page arrows and ${modifier} zoom shortcuts work on the document and toolbar (#1260)`, async ({
    page,
  }) => {
    const viewer = await openSinglePage(page);
    const slot = viewer.locator(".page-slot");
    const originalWidth = await slot.evaluate((el) => el.getBoundingClientRect().width);
    await slot.click();
    await page.keyboard.press("ArrowRight");
    await expectPage(viewer, 2);
    await page.keyboard.press(`${modifier}+=`);
    await expectZoom(viewer, 125);
    await page.keyboard.press(`${modifier}+-`);
    await expectZoom(viewer, 100);
    await page.keyboard.press("ArrowLeft");
    await expectPage(viewer, 1);

    const next = viewer.getByRole("button", { name: "Next", exact: true });
    await next.focus();
    await expect(next).toBeFocused();
    await page.keyboard.press(`${modifier}+=`);
    await expectZoom(viewer, 125);
    await page.keyboard.press(`${modifier}+-`);
    await expectZoom(viewer, 100);

    // Width fit leaves the viewport's own padding and rounds zoom to whole percentages.
    const available = await viewer.locator(".viewport").evaluate((el) => {
      const { paddingLeft, paddingRight } = getComputedStyle(el);
      return el.clientWidth - Number.parseFloat(paddingLeft) - Number.parseFloat(paddingRight);
    });
    const fitted = Math.round((available / originalWidth) * 100);
    expect(fitted).toBeGreaterThan(125);
    await page.keyboard.press(`${modifier}+0`);
    await expectZoom(viewer, fitted);
    await expect
      .poll(() =>
        slot.evaluate((el, width) => Math.abs(el.getBoundingClientRect().width - width), available),
      )
      .toBeLessThanOrEqual(originalWidth * 0.005 + 1);
    await expect(next).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expectPage(viewer, 2);
    await viewer.getByRole("button", { name: "Prev", exact: true }).press("ArrowLeft");
    await expectPage(viewer, 1);
  });
}

async function expectShortcutsIgnored(viewer: Locator, target: Locator) {
  await target.focus();
  await expect(target).toBeFocused();
  await target.press("ArrowRight");
  await expectPage(viewer, 1);
  for (const modifier of ["Control", "Meta"]) {
    for (const key of ["=", "-", "0"]) {
      await target.press(`${modifier}+${key}`);
      await expectZoom(viewer, 100);
    }
  }
  await expect(target).toBeFocused();
}

test("typing in the search field and focusing an external button leave page and zoom unchanged (#1260)", async ({
  page,
}) => {
  const viewer = await openSinglePage(page);
  await viewer.locator(".toolbar").getByRole("button", { name: "Search", exact: true }).click();
  const input = viewer.getByRole("search").getByRole("textbox");
  await input.fill("페이지");
  await input.press("Home");
  await expectShortcutsIgnored(viewer, input);
  await input.press("Escape");
  await viewer.locator(".page-slot").click();
  await page.evaluate(() => {
    const button = document.createElement("button");
    button.textContent = "Host action";
    document.body.prepend(button);
  });
  await expectShortcutsIgnored(viewer, page.getByRole("button", { name: "Host action" }));
});

test("sidebar arrows move between tabs without also turning the document page (#1260)", async ({
  page,
}) => {
  const viewer = await openSinglePage(page);
  const tabs = viewer.getByRole("tablist", { name: "Pages" });
  await tabs.getByRole("tab", { name: "Pages" }).press("ArrowRight");
  await expect(tabs.getByRole("tab", { name: "Outline" })).toBeFocused();
  await expectPage(viewer, 1);
  await viewer.getByRole("button", { name: "Next", exact: true }).click();
  await expectPage(viewer, 2);
  await tabs.getByRole("tab", { name: "Outline" }).press("ArrowLeft");
  await expect(tabs.getByRole("tab", { name: "Pages" })).toBeFocused();
  await expectPage(viewer, 2);
});
