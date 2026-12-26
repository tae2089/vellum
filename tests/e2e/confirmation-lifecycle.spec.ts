import { expect, type Locator, type Page, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { buildTextPdf } from "../../scripts/perf-bench-fixtures.mjs";
import { replaceDocument } from "./replace-document";

const file = (name: string) => ({
  name,
  mimeType: "application/pdf",
  buffer: buildTextPdf(3),
});

async function openDocument(page: Page) {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();
  await replaceDocument(viewer, file("first.pdf"));
  return {
    viewer,
    remove: viewer.locator('[data-thumb-page="1"] [data-page-action="delete"]'),
    dialog: viewer.locator('dialog[data-action="confirm-dialog"]'),
  };
}

async function count(viewer: Locator) {
  return viewer.evaluate(
    (el) => (el as VellumViewerElement).getEngine().getState().document?.pageCount,
  );
}

test("deletion approval is discarded on same-size replacement and read-only changes (#1120)", async ({
  page,
}) => {
  const { viewer, remove, dialog } = await openDocument(page);
  await remove.click();
  await expect(dialog).toBeVisible();
  const oldButton = await dialog.locator('[data-action="confirm"]').elementHandle();
  await remove.evaluate((el: HTMLButtonElement) => el.click());
  await expect(dialog).toHaveCount(1);
  await replaceDocument(viewer, file("next.pdf"));
  await expect(dialog).toHaveCount(0);
  await oldButton?.evaluate((el) => el.click());
  expect(await count(viewer)).toBe(3);
  await remove.click();
  await expect(dialog).toBeVisible();
  await viewer.evaluate((el) => {
    (el as VellumViewerElement).readOnly = true;
  });
  await expect(dialog).toHaveCount(0);
  await expect(remove).toHaveCount(0);
  expect(await count(viewer)).toBe(3);
});

test("old bulk approval cannot apply to another search with the same number of matches (#1120)", async ({
  page,
}) => {
  const { viewer, dialog } = await openDocument(page);
  await viewer.locator('[data-action="toggle-search"]').click();
  const input = viewer.locator(".search-input");
  const button = viewer.locator('[data-action="redact-matches"]');
  await input.fill("token-1");
  await input.press("Enter");
  await expect(button).toBeEnabled();
  const before = await viewer.locator(".search-count").innerText();
  await button.click();
  await expect(dialog).toBeVisible();
  const first = await dialog.locator('[data-action="confirm"]').elementHandle();
  await input.evaluate((el: HTMLInputElement) => {
    el.value = "token-2";
    el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  });
  await expect(dialog).toHaveCount(0);
  await input.press("Enter");
  await expect(button).toBeEnabled();
  await expect(viewer.locator(".search-count")).toHaveText(before);
  await first?.evaluate((el) => el.click());
  const text = await viewer.evaluate(async (el) => {
    const engine = (el as VellumViewerElement).getEngine();
    await engine.getPendingEdits();
    return Promise.all([0, 1].map(async (i) => (await engine.getPageText(i)).fullText));
  });
  expect(text[0]).toContain("token-1");
  expect(text[1]).toContain("token-2");
});

test("page deletion rechecks permissions and starts before later queued edits (#1120)", async ({
  page,
}) => {
  const { viewer, remove, dialog } = await openDocument(page);
  const approve = dialog.locator('[data-action="confirm"]');
  await remove.click();
  await approve.evaluate((button: HTMLButtonElement) => {
    const viewer = (button.getRootNode() as ShadowRoot).host as VellumViewerElement;
    button.click();
    viewer.readOnly = true;
  });
  await expect(remove).toHaveCount(0);
  expect(await count(viewer)).toBe(3);
  await viewer.evaluate((el) => {
    (el as VellumViewerElement).readOnly = false;
  });
  await remove.click();
  const order = await approve.evaluate(async (button: HTMLButtonElement) => {
    const viewer = (button.getRootNode() as ShadowRoot).host as VellumViewerElement;
    const engine = viewer.getEngine();
    const events: string[] = [];
    const original = engine.deletePage.bind(engine);
    engine.deletePage = (index) => {
      events.push("delete");
      return original(index);
    };
    button.click();
    queueMicrotask(() => events.push("next edit"));
    await new Promise(requestAnimationFrame);
    await engine.getPendingEdits();
    return events;
  });
  expect(order).toEqual(["delete", "next edit"]);
  expect(await count(viewer)).toBe(2);
});
