import path from "node:path";
import { expect, type Locator, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { replaceDocument } from "./replace-document";
import { openTextSample } from "./text-selection";
import { copySelection } from "./text-selection-copy";

test.use({ viewport: { width: 1440, height: 1080 }, deviceScaleFactor: 1 });

const pdf = "korean-sample.pdf";
const shortcut = "ControlOrMeta+a";

async function twoPageText(viewer: Locator) {
  await expect(viewer.locator(".viewport .page-slot > .text-layer")).toHaveCount(2, {
    timeout: 15_000,
  });
  return viewer.evaluate(async (host) => {
    const engine = (host as VellumViewerElement).getEngine();
    const pages = await Promise.all([engine.getPageText(0), engine.getPageText(1)]);
    return pages.map((page) => page.fullText.trim().replace(/\r\n?/g, "\n")).join("\n");
  });
}

async function selectFromBlankSpace(viewer: Locator) {
  // The left margin is outside the printed lines, form controls and links in these PDFs.
  const first = viewer.locator('.page-slot[data-page="0"] .text-layer');
  await first.click({ position: { x: 20, y: 240 } });
  await viewer.page().keyboard.press(shortcut);
}

async function selectionIn(viewer: Locator) {
  return viewer.evaluate((host) => {
    const root = host.shadowRoot as ShadowRoot & { getSelection?: () => Selection | null };
    const viewport = root.querySelector(".viewport");
    const selection = root.getSelection?.() ?? document.getSelection();
    if (!selection?.rangeCount || !viewport) return null;
    // Browsers may retarget getRangeAt() to the viewer host outside the shadow tree.
    const selected =
      selection.getComposedRanges?.({ shadowRoots: [root] })[0] ?? selection.getRangeAt(0);
    const range = document.createRange();
    range.setStart(selected.startContainer, selected.startOffset);
    range.setEnd(selected.endContainer, selected.endOffset);
    const spans = [...viewport.querySelectorAll(".text-layer > span")];
    const controls = [...root.querySelectorAll('button, [role="toolbar"], [role="tab"]')];
    return {
      text: selection.toString(),
      withinViewport: viewport.contains(range.commonAncestorContainer),
      coversBody: spans.length > 0 && spans.every((span) => range.intersectsNode(span)),
      coversUI: controls.some((el) => !viewport.contains(el) && range.intersectsNode(el)),
    };
  });
}

async function expectOnlyDocument(viewer: Locator, expected: string) {
  await selectFromBlankSpace(viewer);
  const selection = await selectionIn(viewer);
  expect(selection).toMatchObject({ withinViewport: true, coversBody: true, coversUI: false });
  expect(selection?.text).not.toMatch(/Pages|Outline|Comments/);
  // Native selection strings differ in separators between absolutely positioned lines.
  expect(selection?.text.replace(/\s/g, "")).toBe(expected.replace(/\s/g, ""));
}

test("Select All from a blank page margin selects and copies both PDF pages without viewer controls (#1720)", async ({
  page,
  browserName,
}) => {
  const viewer = await openTextSample(page, pdf);
  for (const name of ["Pages", "Outline", "Comments"]) {
    await expect(viewer.getByRole("tab", { name, exact: true })).toBeVisible();
  }
  const text = await twoPageText(viewer);
  expect(text.split("\n")).toHaveLength(5);
  await expectOnlyDocument(viewer, text);
  if (
    browserName === "chromium" &&
    (await page.evaluate(() => navigator.userAgent.includes("HeadlessChrome/")))
  ) {
    expect((await copySelection(page)).replaceAll("\r\n", "\n")).toBe(text);
  }
});

async function expectNativeSelectAll(input: Locator) {
  const value = "Input selection";
  const page = input.page();
  await input.fill(value);
  await input.press("ArrowLeft");
  await expect(input).toHaveJSProperty("selectionStart", value.length - 1);
  await page.keyboard.press(shortcut);
  await expect(input).toBeFocused();
  await expect(input).toHaveJSProperty("selectionStart", 0);
  await expect(input).toHaveJSProperty("selectionEnd", value.length);
  await page.keyboard.insertText("Replaced");
  await expect(input).toHaveValue("Replaced");
}

test("search and PDF form inputs keep their native Select All behavior (#1720)", async ({
  page,
}) => {
  const viewer = await openTextSample(page, "acroform-sample.pdf");
  await viewer.locator('[data-action="toggle-search"]').click();
  const search = viewer.getByRole("search").getByRole("textbox");
  await expectNativeSelectAll(search);
  await search.press("Escape");
  await expectNativeSelectAll(viewer.locator('input[data-field-name="applicant_name"]'));
});

test("Select All follows the active viewer and leaves the other viewer's input alone (#1720)", async ({
  page,
}) => {
  await page.setViewportSize({ width: 2000, height: 1250 });
  await page.goto("/?diagnostics=1");
  const first = page.locator('section[data-locale="ko"] vellum-viewer');
  const second = page.locator('section[data-locale="en"] vellum-viewer');
  await replaceDocument(first, path.resolve("tests/fixtures", pdf));
  await replaceDocument(second, path.resolve("tests/fixtures/links-sample.pdf"));
  const left = await twoPageText(first);
  const right = await twoPageText(second);
  expect(left).not.toBe(right);
  await expectOnlyDocument(first, left);
  await second.locator('[data-action="toggle-search"]').click();
  const input = second.getByRole("search").getByRole("textbox");
  await expectNativeSelectAll(input);
  await input.press("Escape");
  await expectOnlyDocument(second, right);
  await expectOnlyDocument(first, left);
});

test("disabling text selection prevents Select All without falling back to viewer controls (#1720)", async ({
  page,
}) => {
  const viewer = await openTextSample(page, pdf);
  const text = await twoPageText(viewer);
  for (const disabled of [true, false]) {
    await viewer.evaluate(async (host, value) => {
      const element = host as VellumViewerElement;
      element.disableTextSelection = value;
      await element.updateComplete;
    }, disabled);
    if (disabled) {
      await selectFromBlankSpace(viewer);
      expect(await page.evaluate(() => document.getSelection()?.toString() ?? "")).toBe("");
      expect((await selectionIn(viewer))?.text ?? "").toBe("");
    } else {
      await expectOnlyDocument(viewer, text);
    }
  }
});

for (const emptyCover of [false, true]) {
  test(`Select All copies the unmounted second page with a ${emptyCover ? "blank" : "printed"} cover (#1720)`, async ({
    page,
    browserName,
  }) => {
    await page.goto("/");
    const viewer = page.locator("vellum-viewer");
    await viewer.evaluate(async (el, blank) => {
      const host = el as VellumViewerElement;
      host.viewMode = "single";
      await host.updateComplete;
      if (blank) {
        const engine = host.getEngine();
        const read = engine.getPageText.bind(engine);
        engine.getPageText = async (index, options) => {
          const text = await read(index, options);
          return index === 0 ? { ...text, fullText: "", spans: [] } : text;
        };
      }
    }, emptyCover);
    await replaceDocument(viewer, path.resolve("tests/fixtures", pdf));
    await expect(viewer.locator(".page-slot")).toHaveCount(1);
    const canvas = viewer.locator(".page-slot canvas");
    await expect(canvas).toBeVisible();
    if (!emptyCover) await expect(viewer.locator(".text-layer")).toBeVisible();
    const expected = await viewer.evaluate(async (host) => {
      const engine = (host as VellumViewerElement).getEngine();
      const pages = await Promise.all([engine.getPageText(0), engine.getPageText(1)]);
      return pages
        .map((page) => page.fullText.trim().replace(/\r\n?/g, "\n"))
        .filter(Boolean)
        .join("\n");
    });
    const box = await canvas.boundingBox();
    if (!box) throw new Error("Missing cover");
    await page.mouse.click(box.x + 20, box.y + 240);
    await page.keyboard.press(shortcut);
    const viewport = viewer.locator("main.viewport");
    await expect
      .poll(() =>
        viewport.evaluate((el) => {
          const event = new ClipboardEvent("copy", {
            clipboardData: new DataTransfer(),
            bubbles: true,
            composed: true,
            cancelable: true,
          });
          el.dispatchEvent(event);
          return event.clipboardData?.getData("text/plain").replaceAll("\r\n", "\n");
        }),
      )
      .toBe(expected);
    if (
      browserName === "chromium" &&
      (await page.evaluate(() => navigator.userAgent.includes("HeadlessChrome/")))
    ) {
      expect((await copySelection(page)).replaceAll("\r\n", "\n")).toBe(expected);
    }
    await expect(viewer.locator(".page-slot")).toHaveCount(1);
  });
}
