import { expect, type Locator, type Page, test } from "@playwright/test";
import { getMessages } from "../../packages/core/src/i18n.js";
import type { ContentEditCommand, NormalizedRect } from "../../packages/core/src/index.js";
import type { VellumContentEditOverlayElement } from "../../packages/ui/src/components/content-edit-overlay.js";
import { loadDemoComponents } from "./load-demo-components";

const first = { left: 0.1, top: 0.2, width: 0.3, height: 0.4 };
const second = { left: 0.6, top: 0.3, width: 0.2, height: 0.5 };
const fields = ["left", "top", "width", "height"] as const;
const invalidInputs = [
  { field: "width", value: "", tab: true },
  { field: "height", value: "", tab: false },
  { field: "width", value: "0", tab: false },
  { field: "height", value: "0", tab: true },
  { field: "width", value: "-0.1", tab: true },
  { field: "height", value: "-0.1", tab: false },
  { field: "left", value: "", tab: false },
  { field: "top", value: "", tab: true },
] as const;

async function mount(page: Page, locale: "ko" | "en") {
  await page.goto("/");
  await loadDemoComponents(page, "vellum-content-edit-overlay");
  const session = await page.evaluateHandle(
    async ({ locale, first, second }) => {
      const overlay = document.createElement(
        "vellum-content-edit-overlay",
      ) as VellumContentEditOverlayElement;
      overlay.locale = locale;
      overlay.imageObjects = [
        { pageIndex: 0, objectIndex: 3, rect: first, pixelWidth: 300, pixelHeight: 400 },
        { pageIndex: 0, objectIndex: 4, rect: second, pixelWidth: 200, pixelHeight: 500 },
      ];
      const events: { action: string; detail: ContentEditCommand }[] = [];
      for (const action of ["image", "undo", "redo"]) {
        overlay.addEventListener(`vellum-content-edit-${action}`, (event) => {
          const { detail } = event as CustomEvent<ContentEditCommand>;
          events.push({ action, detail: structuredClone(detail) });
        });
      }
      document.body.replaceChildren(overlay);
      await overlay.updateComplete;
      return { overlay, events };
    },
    { locale, first, second },
  );
  const ui = getMessages(locale).ui;
  const host = page.locator("vellum-content-edit-overlay");
  const boxes = host.locator("[data-image-obj]");
  await boxes.first().click();
  const inputs = host.locator('[data-editor="image"] input');
  await expect(inputs).toHaveCount(4);
  const names = {
    left: ui.contentEditImageLeft,
    top: ui.contentEditImageTop,
    width: ui.contentEditImageWidth,
    height: ui.contentEditImageHeight,
  };
  const input = (field: keyof NormalizedRect) => inputs.nth(fields.indexOf(field));
  for (const field of fields) {
    await expect(input(field)).toHaveAccessibleName(names[field]);
  }
  const apply = host.locator('[data-action="apply-image"]');
  await expect(apply).toHaveAccessibleName(ui.contentEditApplyImage);
  const alert = host.getByRole("alert");
  const state = () =>
    session.evaluate(({ overlay, events }) => ({
      rects: overlay.imageObjects.map(({ rect }) => rect),
      history: overlay.history.getState(),
      events,
    }));
  const applyDirectly = () => session.evaluate(({ overlay }) => overlay.applyImageTransform());
  const expectInvalid = async (field: Locator) => {
    await expect(field).toHaveAttribute("aria-invalid", "true");
    await expect(alert).toBeVisible();
    await expect(alert).toHaveText(ui.contentEditImageInvalid);
    await expect(apply).toBeDisabled();
  };
  const expectValid = async (rect: NormalizedRect) => {
    await expect(alert).toBeHidden();
    await expect(apply).toBeEnabled();
    for (const field of fields) {
      await expect(input(field)).toHaveValue(String(rect[field]));
      await expect(input(field)).not.toHaveAttribute("aria-invalid", "true");
    }
  };
  return {
    boxes,
    input,
    apply,
    applyDirectly,
    state,
    expectInvalid,
    expectValid,
    undo: host.locator('[data-action="edit-undo"]'),
    redo: host.locator('[data-action="edit-redo"]'),
  };
}

for (const locale of ["ko", "en"] as const) {
  test(`${locale}: invalid dimensions and empty coordinates cannot change an image or discard redo (#1631)`, async ({
    page,
  }) => {
    const ui = await mount(page, locale);
    await ui.input("width").fill("0.35");
    await ui.apply.click();
    await ui.undo.click();
    const before = await ui.state();
    expect(before.rects).toEqual([first, second]);
    expect(before.history).toEqual({ canUndo: false, canRedo: true, undoCount: 0, redoCount: 1 });
    for (const { field, value, tab } of invalidInputs) {
      await test.step(`${field} = ${value || "empty"}, ${tab ? "Tab" : "immediate apply"}`, async () => {
        const input = ui.input(field);
        await input.fill(value);
        if (tab) await input.press("Tab");
        else {
          await expect(input).toBeFocused();
          await ui.applyDirectly();
        }
        await expect(input).toHaveValue(value);
        await ui.expectInvalid(input);
        // Send real pointer input without waiting for the disabled button to enable.
        await ui.apply.click({ force: true });
        await ui.applyDirectly();
        await ui.expectInvalid(input);
        await expect(ui.undo).toBeDisabled();
        await expect(ui.redo).toBeEnabled();
        expect(await ui.state()).toEqual(before);
        await input.fill(String(first[field]));
        await input.press("Tab");
        await ui.expectValid(first);
      });
    }
    await ui.redo.click();
    await ui.expectValid({ ...first, width: 0.35 });
  });

  test(`${locale}: correcting both dimensions applies the visible rectangle exactly once and supports undo and redo (#1631)`, async ({
    page,
  }) => {
    const ui = await mount(page, locale);
    const corrected = { left: 0, top: 0, width: 0.33, height: 0.42 };
    await ui.input("width").fill("");
    await ui.input("height").fill("");
    await ui.expectInvalid(ui.input("width"));
    await ui.expectInvalid(ui.input("height"));
    await ui.input("width").fill("0.33");
    await ui.expectInvalid(ui.input("height"));
    await ui.applyDirectly();
    expect(await ui.state()).toEqual({
      rects: [first, second],
      events: [],
      history: { canUndo: false, canRedo: false, undoCount: 0, redoCount: 0 },
    });

    await ui.input("left").fill("0");
    await ui.input("top").fill("0");
    await ui.input("height").fill("0.42");
    await ui.expectValid(corrected);
    await ui.apply.press("Enter");
    const detail = {
      kind: "transform-image",
      pageIndex: 0,
      objectIndex: 3,
      before: first,
      after: corrected,
    };
    expect(await ui.state()).toEqual({
      rects: [corrected, second],
      events: [{ action: "image", detail }],
      history: { canUndo: true, canRedo: false, undoCount: 1, redoCount: 0 },
    });
    await ui.undo.click();
    await ui.expectValid(first);
    expect((await ui.state()).rects).toEqual([first, second]);
    await ui.redo.press("Space");
    await ui.expectValid(corrected);
    expect(await ui.state()).toEqual({
      rects: [corrected, second],
      events: ["image", "undo", "redo"].map((action) => ({ action, detail })),
      history: { canUndo: true, canRedo: false, undoCount: 1, redoCount: 0 },
    });
  });

  test(`${locale}: changing images discards the invalid draft without affecting either image (#1631)`, async ({
    page,
  }) => {
    const ui = await mount(page, locale);
    const initial = await ui.state();
    await ui.input("height").fill("");
    await ui.expectInvalid(ui.input("height"));
    await ui.boxes.last().click();
    await ui.expectValid(second);
    await ui.boxes.first().press("Enter");
    await ui.expectValid(first);
    expect(await ui.state()).toEqual(initial);
  });
}

test("typing a sign and decimal point preserves the whole value while editing (#1631)", async ({
  page,
}) => {
  const ui = await mount(page, "ko");
  const width = ui.input("width");
  await width.selectText();
  await width.pressSequentially("-0.1", { delay: 45 });
  await ui.expectInvalid(width);
  await expect(width).toHaveValue("-0.1");
  await width.selectText();
  await width.pressSequentially(".25", { delay: 45 });
  await expect(ui.apply).toBeEnabled();
  expect(await width.evaluate((input) => (input as HTMLInputElement).valueAsNumber)).toBe(0.25);
  await width.press("ArrowUp");
  await expect(width).toHaveValue("0.26");
  const left = ui.input("left");
  await left.selectText();
  await left.pressSequentially("-0.05", { delay: 45 });
  await expect(left).toHaveValue("-0.05");
  await ui.apply.click();
  expect((await ui.state()).rects[0]).toEqual({ ...first, left: -0.05, width: 0.26 });
});
