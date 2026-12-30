import { expect, type Locator, type Page, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { buildTextPdf } from "../../scripts/perf-bench-fixtures.mjs";
import { annotate } from "../more-menu";
import { replaceDocument } from "./replace-document";

const cursor = (viewer: Locator) => viewer.locator(".annotation-cursor");
const layer = (viewer: Locator, page = 0) =>
  viewer.locator(`.annotation-layer[data-page="${page}"]`);
const status = (viewer: Locator) => viewer.locator('[data-status="annotation-cursor"]');

const marks = (viewer: Locator) =>
  viewer.evaluate((el) => (el as VellumViewerElement).getEngine().listAnnotations());

async function open(page: Page) {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await replaceDocument(viewer, {
    name: "keyboard.pdf",
    mimeType: "application/pdf",
    buffer: buildTextPdf(3),
  });
  await annotate(viewer);
  return viewer;
}

async function choose(page: Page, viewer: Locator, tool: string) {
  await viewer.locator(`button[data-tool="${tool}"]`).focus();
  await page.keyboard.press("Enter");
}

async function press(page: Page, key: string, times: number) {
  for (let i = 0; i < times; i += 1) await page.keyboard.press(key);
}

/** Where the cursor is on its page, from 0 to 1, as it is seen. */
async function cursorPoint(viewer: Locator, page = 0) {
  const box = await layer(viewer, page).boundingBox();
  const at = await cursor(viewer).boundingBox();
  if (!box || !at) throw new Error("No cursor on the page");
  return {
    x: (at.x + at.width / 2 - box.x) / box.width,
    y: (at.y + at.height / 2 - box.y) / box.height,
  };
}

for (const tool of ["rectangle", "highlight", "underline", "strikeOut", "redact", "ink"]) {
  test(`${tool} is drawn between two presses`, async ({ page }) => {
    const viewer = await open(page);
    await choose(page, viewer, tool);
    await expect(layer(viewer)).toBeFocused();
    await expect(cursor(viewer)).toBeVisible();
    const from = await cursorPoint(viewer);
    await page.keyboard.press("Enter");
    await press(page, "Shift+ArrowRight", 2);
    await press(page, "ArrowDown", 4);
    const to = await cursorPoint(viewer);
    expect(to.x).toBeGreaterThan(from.x);
    expect(await marks(viewer)).toHaveLength(0);
    await page.keyboard.press("Enter");
    await expect.poll(() => marks(viewer)).toHaveLength(1);
    const [mark] = await marks(viewer);
    expect(mark.kind.type).toBe(tool);
    expect(mark.pageIndex).toBe(0);
    expect(mark.rect.x).toBeCloseTo(from.x, 1);
    expect(mark.rect.x + mark.rect.width).toBeCloseTo(to.x, 1);
    await expect(viewer.locator(`button[data-tool="${tool}"]`)).toBeFocused();
    await expect(status(viewer)).toHaveText(/추가했습니다|added/i);
  });
}

test("a pending key gesture announces only its own saved mark (#4226)", async ({ page }) => {
  const viewer = await open(page);
  await viewer.evaluate((el) => {
    const host = el as VellumViewerElement;
    const engine = host.getEngine();
    const add = engine.addAnnotation;
    engine.addAnnotation = async (annotation) => {
      engine.addAnnotation = add;
      const release = new Promise<void>((resolve) =>
        host.addEventListener("release-keyboard-annotation", () => resolve(), { once: true }),
      );
      await add({ ...annotation, id: "unrelated-annotation" });
      await host.syncAnnotations();
      return release.then(() => add(annotation));
    };
  });

  await choose(page, viewer, "rectangle");
  await expect(layer(viewer)).toBeFocused();
  await page.keyboard.press("Enter");
  await press(page, "Shift+ArrowRight", 2);
  await press(page, "ArrowDown", 4);
  await page.keyboard.press("Enter");

  await expect.poll(() => marks(viewer)).toHaveLength(1);
  await expect(layer(viewer).locator('[data-annot-id="unrelated-annotation"]')).toBeAttached();
  await expect(status(viewer)).toHaveText("");
  await viewer.dispatchEvent("release-keyboard-annotation");
  await expect.poll(() => marks(viewer)).toHaveLength(2);
  await expect(status(viewer)).toHaveText(/추가했습니다|added/i);
});

for (const tool of ["note", "freeText"]) {
  test(`${tool} takes its text first, then a place`, async ({ page }) => {
    const viewer = await open(page);
    await choose(page, viewer, tool);
    await expect(viewer.locator(".note-input")).toBeFocused();
    await page.keyboard.type("typed only");
    await page.keyboard.press("Enter");
    await expect(layer(viewer)).toBeFocused();
    await press(page, "Shift+ArrowUp", 2);
    await page.keyboard.press("Space");
    await expect.poll(() => marks(viewer)).toHaveLength(1);
    expect(JSON.stringify((await marks(viewer))[0].kind)).toContain("typed only");
  });
}

test("a stamp is chosen, then placed", async ({ page }) => {
  const viewer = await open(page);
  await choose(page, viewer, "stamp");
  await expect(viewer.locator('.stamp-option[aria-pressed="true"]')).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(layer(viewer)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(() => marks(viewer)).toHaveLength(1);
});

test("a signature from an image is placed", async ({ page }) => {
  const viewer = await open(page);
  await choose(page, viewer, "signature");
  const modal = viewer.locator("vellum-signature-modal");
  await modal.locator("#sig-image-picker").setInputFiles({
    name: "sign.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      "base64",
    ),
  });
  const apply = modal.locator('[data-sig-action="apply"]');
  await expect(apply).toBeEnabled();
  await apply.focus();
  await page.keyboard.press("Enter");
  await expect(layer(viewer)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(() => marks(viewer)).toHaveLength(1);
  expect((await marks(viewer))[0].kind.type).toBe("signature");
});

test("closing the signature dialog returns to its button", async ({ page }) => {
  const viewer = await open(page);
  await choose(page, viewer, "signature");
  await expect(viewer.locator('vellum-signature-modal [data-sig-action="close"]')).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(viewer.locator('button[data-tool="signature"]')).toBeFocused();
});

test("Escape drops the shape first, then the tool", async ({ page }) => {
  const viewer = await open(page);
  await choose(page, viewer, "rectangle");
  await expect(cursor(viewer)).toBeVisible();
  await page.keyboard.press("Enter");
  await press(page, "Shift+ArrowRight", 1);
  await expect(viewer.locator(".annot-draft")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(viewer.locator(".annot-draft")).toHaveCount(0);
  await expect(layer(viewer)).toBeFocused();
  await expect(layer(viewer)).toHaveAttribute("data-tool", "rectangle");
  await page.keyboard.press("Escape");
  await expect(layer(viewer)).toHaveAttribute("data-tool", "select");
  await expect(viewer.locator('button[data-tool="rectangle"]')).toBeFocused();
  expect(await marks(viewer)).toHaveLength(0);
});

test("a shape without a size stays open and says so", async ({ page }) => {
  const viewer = await open(page);
  await choose(page, viewer, "rectangle");
  await expect(cursor(viewer)).toBeVisible();
  await press(page, "Enter", 2);
  await expect(status(viewer)).toHaveText(/작|small/i);
  await expect(viewer.locator(".annot-draft")).toHaveCount(1);
  await press(page, "Shift+ArrowRight", 1);
  await press(page, "Shift+ArrowDown", 1);
  await page.keyboard.press("Enter");
  await expect.poll(() => marks(viewer)).toHaveLength(1);
});

test("a held Enter does not finish what it started", async ({ page }) => {
  const viewer = await open(page);
  await choose(page, viewer, "ink");
  await expect(cursor(viewer)).toBeVisible();
  await page.keyboard.down("Enter");
  await page.keyboard.down("Enter");
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  expect(await marks(viewer)).toHaveLength(0);
});

test("the mark lands under the cursor on a turned page and undo removes it", async ({ page }) => {
  const viewer = await open(page);
  await viewer.evaluate((el) => (el as VellumViewerElement).getEngine().rotateClockwise());
  await choose(page, viewer, "rectangle");
  await expect(layer(viewer)).toBeFocused();
  await press(page, "Shift+ArrowLeft", 2);
  const from = await cursorPoint(viewer);
  await page.keyboard.press("Enter");
  await press(page, "Shift+ArrowRight", 2);
  await press(page, "Shift+ArrowDown", 1);
  await page.keyboard.press("Enter");
  const item = layer(viewer).locator("[data-annot-id]");
  await expect(item).toHaveCount(1);
  const box = await layer(viewer).boundingBox();
  const at = await item.boundingBox();
  if (!box || !at) throw new Error("No mark on the page");
  expect((at.x - box.x) / box.width).toBeCloseTo(from.x, 1);
  expect((at.y - box.y) / box.height).toBeCloseTo(from.y, 1);
  await viewer.locator('button[data-action="undo"]').focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => marks(viewer)).toHaveLength(0);
});

test("PageDown takes the cursor to the next page", async ({ page }) => {
  const viewer = await open(page);
  await choose(page, viewer, "rectangle");
  await expect(layer(viewer)).toBeFocused();
  await page.keyboard.press("PageDown");
  await expect(layer(viewer, 1)).toBeFocused();
  await expect(cursor(viewer)).toBeInViewport();
  await page.keyboard.press("Enter");
  await press(page, "Shift+ArrowRight", 1);
  await press(page, "Shift+ArrowDown", 1);
  await page.keyboard.press("Enter");
  await expect.poll(() => marks(viewer)).toHaveLength(1);
  expect((await marks(viewer))[0].pageIndex).toBe(1);
});

for (const [locale, edge] of [
  ["en", "Page edge"],
  ["ko", "페이지 경계"],
] as const) {
  test(`an enlarged page reports each cursor step and its edge (${locale})`, async ({ page }) => {
    const viewer = await open(page);
    await viewer.evaluate((el, language) => {
      const host = el as VellumViewerElement;
      host.locale = language;
      host.getEngine().setZoom(4);
    }, locale);
    await choose(page, viewer, "rectangle");
    await expect(cursor(viewer)).toBeVisible();
    const box = await layer(viewer).boundingBox();
    if (!box) throw new Error("No page");
    expect(box.width).toBeGreaterThan(2000);

    const progress = status(viewer);
    await expect(progress).toHaveAttribute("aria-live", "polite");
    const texts = [await progress.innerText()];
    const start = await cursorPoint(viewer);
    for (let step = 0; step < 3; step += 1) {
      await page.keyboard.press("ArrowRight");
      texts.push(await progress.innerText());
    }
    expect((await cursorPoint(viewer)).x).toBeCloseTo(start.x + 15 / box.width, 3);
    expect(new Set(texts).size).toBe(texts.length);
    expect(
      texts.every((text) =>
        locale === "ko" ? text.startsWith("가로 ") : text.includes(" across"),
      ),
    ).toBe(true);

    for (let step = 0; step <= Math.ceil(box.width / 50); step += 1) {
      if ((await cursor(viewer).evaluate((el) => (el as HTMLElement).style.left)) === "0%") break;
      await page.keyboard.press("Shift+ArrowLeft");
    }
    await expect(progress).not.toHaveText(edge);
    const atEdge = await cursorPoint(viewer);
    expect(atEdge.x).toBeCloseTo(0, 3);
    await page.keyboard.press("ArrowLeft");
    await expect(progress).toHaveText(edge);
    expect(await cursorPoint(viewer)).toEqual(atEdge);
    await page.keyboard.press("ArrowRight");
    await expect(progress).not.toHaveText(edge);
  });
}

test("the cursor stays on the page and in view", async ({ page }) => {
  const viewer = await open(page);
  await choose(page, viewer, "rectangle");
  await expect(cursor(viewer)).toBeVisible();
  await press(page, "Shift+ArrowDown", 40);
  await expect(cursor(viewer)).toBeInViewport();
  expect((await cursorPoint(viewer)).y).toBeLessThanOrEqual(1.001);
  await expect(layer(viewer)).toBeFocused();
});

test("leaving the page drops an open shape so the mouse can draw", async ({ page }) => {
  const viewer = await open(page);
  await choose(page, viewer, "rectangle");
  await expect(cursor(viewer)).toBeVisible();
  await page.keyboard.press("Enter");
  await press(page, "Shift+ArrowRight", 1);
  await viewer.locator('button[data-tool="rectangle"]').focus();
  await expect(viewer.locator(".annot-draft")).toHaveCount(0);
  const box = await layer(viewer).boundingBox();
  if (!box) throw new Error("No page");
  await page.mouse.move(box.x + 80, box.y + 80);
  await page.mouse.down();
  await expect(cursor(viewer)).toBeHidden();
  await page.mouse.move(box.x + 200, box.y + 160, { steps: 4 });
  await page.mouse.up();
  await expect.poll(() => marks(viewer)).toHaveLength(1);
});

test("choosing a tool with the mouse shows no cursor", async ({ page }) => {
  const viewer = await open(page);
  await viewer.locator('button[data-tool="rectangle"]').click();
  await expect(layer(viewer)).toHaveAttribute("data-tool", "rectangle");
  await expect(cursor(viewer)).toHaveCount(0);
  await expect(layer(viewer)).not.toBeFocused();
});

test("a viewer that turns read-only drops the cursor and places nothing", async ({ page }) => {
  const viewer = await open(page);
  await choose(page, viewer, "rectangle");
  await expect(cursor(viewer)).toBeVisible();
  await viewer.evaluate((el) => {
    (el as VellumViewerElement).readOnly = true;
  });
  await expect(cursor(viewer)).toHaveCount(0);
  await page.keyboard.press("Enter");
  await press(page, "Shift+ArrowRight", 2);
  await press(page, "Shift+ArrowDown", 2);
  await page.keyboard.press("Enter");
  expect(await marks(viewer)).toHaveLength(0);
});

test("PageDown keeps the cursor when one page is shown at a time", async ({ page }) => {
  const viewer = await open(page);
  await viewer.evaluate((el) => {
    (el as VellumViewerElement).viewMode = "single";
  });
  await expect(viewer.locator(".annotation-layer")).toHaveCount(1);
  await choose(page, viewer, "rectangle");
  await expect(cursor(viewer)).toBeVisible();
  await page.keyboard.press("PageDown");
  await expect(layer(viewer, 1)).toBeFocused();
  await expect(cursor(viewer)).toBeVisible();
  await page.keyboard.press("PageUp");
  await expect(layer(viewer)).toBeFocused();
  await expect(cursor(viewer)).toBeVisible();
});

test("a second refusal is announced again", async ({ page }) => {
  const viewer = await open(page);
  await choose(page, viewer, "rectangle");
  await expect(cursor(viewer)).toBeVisible();
  await press(page, "Enter", 2);
  await expect(status(viewer)).toHaveText(/작|small/i);
  await status(viewer).evaluate((el) => {
    new MutationObserver(() => {
      el.dataset.announced = "again";
    }).observe(el, { childList: true, characterData: true, subtree: true });
  });
  await page.keyboard.press("Enter");
  await expect(status(viewer)).toHaveAttribute("data-announced", "again");
  await expect(status(viewer)).toHaveText(/작|small/i);
});

test("the cursor can be seen with the colours of the system", async ({ page, browserName }) => {
  test.skip(browserName === "webkit", "WebKit does not emulate forced colours");
  await page.emulateMedia({ forcedColors: "active", colorScheme: "light" });
  const viewer = await open(page);
  await choose(page, viewer, "rectangle");
  await expect(cursor(viewer)).toBeVisible();
  const colours = await cursor(viewer).evaluate((el) => ({
    line: getComputedStyle(el, "::before").backgroundColor,
    hint: getComputedStyle(el.firstElementChild as Element).backgroundColor,
  }));
  expect(colours.line).not.toBe(colours.hint);
});

for (const tool of ["ink", "highlight"] as const) {
  test(`${tool} selection stays within the page at the keyboard cursor boundary (#4100)`, async ({
    page,
  }) => {
    const viewer = await open(page);
    await choose(page, viewer, tool);
    const drawing = layer(viewer);
    await expect(drawing).toBeFocused();
    const box = await drawing.boundingBox();
    if (!box) throw new Error("Missing annotation layer");
    const isInk = tool === "ink";
    await press(
      page,
      isInk ? "Shift+ArrowRight" : "Shift+ArrowDown",
      Math.ceil((isInk ? box.width : box.height) / 50),
    );
    await page.keyboard.press("Enter");
    await press(page, isInk ? "ArrowDown" : "ArrowRight", 4);
    await page.keyboard.press("Enter");
    await expect.poll(() => marks(viewer)).toHaveLength(1);
    const [mark] = await marks(viewer);
    expect(mark.kind.type).toBe(tool);
    const farEdge = isInk ? mark.rect.x + mark.rect.width : mark.rect.y + mark.rect.height;
    expect(farEdge).toBeCloseTo(1, 7);
    if (mark.kind.type === "ink") {
      expect(mark.kind.strokes[0].every((point) => point.x === 1)).toBe(true);
    }
  });
}
