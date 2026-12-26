import { expect, type Locator, type Page, test } from "@playwright/test";
import { getMessages } from "../../packages/core/src/i18n.js";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { buildTextPdf } from "../../scripts/perf-bench-fixtures.mjs";
import { replaceDocument } from "./replace-document";

type Locale = "ko" | "en";
type Operation = "page deletion" | "bulk redaction";
const query = "Target";

async function openDocument(page: Page, locale: Locale) {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await viewer.evaluate((el, language) => {
    el.setAttribute("theme", "high-contrast");
    el.setAttribute("locale", language);
  }, locale);
  // Three matches on two of three pages. Preserve the PDF object offsets and stream lengths.
  const pdf = buildTextPdf(3)
    .toString("ascii")
    .replace("Vellum Perf Page 1 token-1", "Target Perf Page 1  Target")
    .replace("Vellum Perf Page 2", "Target Perf Page 2");
  await replaceDocument(viewer, {
    name: "confirmation.pdf",
    buffer: Buffer.from(pdf, "ascii"),
    mimeType: "application/pdf",
  });
  await expect(viewer).toHaveAttribute("theme", "high-contrast");
  await expect(viewer.locator(".page-input + span")).toHaveText("/ 3");
  await expect(viewer.locator(".text-layer").first()).toContainText("Target Perf Page 1");
  await viewer.evaluate(async (el) => {
    const host = el as VellumViewerElement;
    await host.getEngine().addAnnotation({
      id: "keep-box",
      pageIndex: 0,
      rect: { x: 0.24, y: 0.3, width: 0.2, height: 0.08 },
      color: { r: 20, g: 130, b: 210, a: 255 },
      author: null,
      createdAt: null,
      kind: { type: "rectangle", strokeWidth: 0.004, fill: null },
    });
    await host.syncAnnotations();
  });
  await expect(viewer.locator('[data-annot-id="keep-box"]')).toBeVisible();
  return viewer;
}

async function observeEdits(viewer: Locator) {
  return viewer.evaluateHandle((el) => {
    const engine = (el as VellumViewerElement).getEngine();
    const calls = { deletions: [] as number[], redactions: 0 };
    const remove = engine.deletePage.bind(engine);
    const redact = engine.applyRedactions.bind(engine);
    engine.deletePage = (index) => {
      calls.deletions.push(index);
      return remove(index);
    };
    engine.applyRedactions = (regions) => {
      calls.redactions++;
      return redact(regions);
    };
    return calls;
  });
}

async function documentState(viewer: Locator) {
  return viewer.evaluate(async (el) => {
    const engine = (el as VellumViewerElement).getEngine();
    await engine.getPendingEdits();
    const pages = engine.getState().document?.pages ?? [];
    return {
      text: await Promise.all(
        pages.map(async ({ pageIndex }) => (await engine.getPageText(pageIndex)).fullText),
      ),
      annotations: await engine.listAnnotations(),
      history: await engine.getHistoryState(),
      revision: engine.getEditRevision(),
    };
  });
}

async function expectFocusRing(button: Locator) {
  await expect(button).toBeFocused();
  await expect(button).toBeInViewport({ ratio: 1 });
  await expect(button).toHaveCSS("outline-style", "solid");
  await expect(button).toHaveCSS("outline-color", "rgb(255, 255, 0)");
  await expect(button).toHaveCSS("outline-width", "3px");
}

async function exerciseDialog(page: Page, locale: Locale, operation: Operation) {
  const viewer = await openDocument(page, locale);
  const ui = getMessages(locale).ui;
  const deleting = operation === "page deletion";
  const dialog = viewer.locator('dialog[data-action="confirm-dialog"]');
  const cancel = dialog.locator('button[data-action="cancel"]');
  const confirm = dialog.locator('button[data-action="confirm"]');
  const trigger = viewer.locator(
    deleting
      ? '[data-thumb-page="1"] [data-page-action="delete"]'
      : '[data-action="redact-matches"]',
  );
  const bar = viewer.getByRole("search");
  const input = bar.getByRole("textbox");
  const action = deleting ? ui.deletePage : ui.redactAllMatches;
  const title = deleting ? ui.deletePageConfirmTitle : ui.bulkRedactionConfirmTitle;
  const description = deleting
    ? ui.deletePageConfirmMessage.replace("{page}", "2")
    : ui.bulkRedactionConfirmMessage.replace("{count}", "3").replace("{pages}", "2");

  if (!deleting) {
    await viewer.locator('[data-action="toggle-search"]').click();
    await input.fill(query);
    await input.press("Enter");
    await expect(bar.getByRole("status")).toHaveText("1 / 3");
  }
  const calls = await observeEdits(viewer);
  const before = await documentState(viewer);
  await expect(trigger).toHaveAccessibleName(action);
  await expect(trigger).toHaveCSS("color", "rgb(255, 255, 255)");
  await trigger.focus();

  async function open(key: "Enter" | "Space") {
    await expect(trigger).toBeFocused();
    await page.keyboard.press(key);
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveRole("dialog");
    await expect(dialog).toHaveAccessibleName(title);
    await expect(dialog).toHaveAttribute("aria-modal", "true");
    await expect(dialog).toHaveAccessibleDescription(`${description} ${ui.a11yDialogEscapeHint}`);
    await expect(dialog.locator("#confirm-message")).toHaveText(description);
    await expect(dialog.locator("#confirm-escape")).toHaveText(ui.a11yDialogEscapeHint);
    await expect(dialog).not.toContainText(query);
    await expect(cancel).toHaveAccessibleName(ui.cancel);
    await expect(confirm).toHaveAccessibleName(action);
    await expect(dialog).toHaveCSS("background-color", "rgb(0, 0, 0)");
    await expect(dialog).toHaveCSS("color", "rgb(255, 255, 255)");
    await expectFocusRing(cancel);
  }

  async function expectCanceled() {
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
    await expect(viewer.locator('[data-annot-id="keep-box"]')).toBeVisible();
    await expect(viewer.locator(".page-input + span")).toHaveText("/ 3");
    if (!deleting) {
      await expect(input).toHaveValue(query);
      await expect(bar.getByRole("status")).toHaveText("1 / 3");
      await expect(viewer.locator(".search-hit.active").first()).toBeVisible();
    }
    expect(await documentState(viewer)).toEqual(before);
    expect(await calls.jsonValue()).toEqual({ deletions: [], redactions: 0 });
  }

  await open("Enter");
  for (const [key, target] of [
    ["Tab", confirm],
    ["Tab", cancel],
    ["Shift+Tab", confirm],
    ["Shift+Tab", cancel],
  ] as const) {
    await page.keyboard.press(key);
    await expectFocusRing(target);
  }
  await page.keyboard.press("Escape");
  await expectCanceled();

  await open("Space");
  await page.keyboard.press("Enter");
  await expectCanceled();

  await open("Enter");
  await page.keyboard.press("Tab");
  await expectFocusRing(confirm);
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  if (deleting) {
    await expect(viewer.locator(".page-input + span")).toHaveText("/ 2");
  } else {
    await expect(input).toHaveValue("");
    await expect(viewer.locator(".search-hit")).toHaveCount(0);
  }
  const after = await documentState(viewer);
  expect(after.revision).toBe(before.revision + 1);
  if (deleting) {
    expect(after.text).toEqual([before.text[0], before.text[2]]);
    expect(await calls.jsonValue()).toEqual({ deletions: [1], redactions: 0 });
  } else {
    expect(after.text).toHaveLength(3);
    expect(after.text.join("")).not.toContain(query);
    expect(after.text[2]).toBe(before.text[2]);
    expect(await calls.jsonValue()).toEqual({ deletions: [], redactions: 1 });
  }
  await calls.dispose();
}

for (const locale of ["ko", "en"] as const) {
  for (const operation of ["page deletion", "bulk redaction"] as const) {
    test(`high contrast ${operation} supports keyboard cancellation and one confirmation in ${locale} (#1120)`, async ({
      page,
    }) => {
      await exerciseDialog(page, locale, operation);
    });
  }
}
