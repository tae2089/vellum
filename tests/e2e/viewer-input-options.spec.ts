import path from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { annotate } from "../more-menu";
import { replaceDocument } from "./replace-document";

const korean = path.resolve("tests/fixtures/korean-sample.pdf");
const acroform = path.resolve("tests/fixtures/acroform-sample.pdf");
const title = '.page-slot[data-page="0"] .text-layer span';
const applicant = 'input[data-field-name="applicant_name"]';
const agreement = 'input[data-field-name="agree_terms"]';

type InputOptions = Pick<
  VellumViewerElement,
  | "disableForms"
  | "disableTextSelection"
  | "keepSelectedTool"
  | "redactionFillColor"
  | "redactionOutlineColor"
  | "disableContextMenu"
>;

async function openDocument(page: Page, pdf = korean) {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();
  await replaceDocument(viewer, pdf);
  if (pdf === korean) {
    await expect(viewer.locator(title).first()).toContainText("Vellum 한글 PDF 렌더링 테스트");
  }
  return viewer;
}

async function configure(viewer: Locator, options: Partial<InputOptions>) {
  await viewer.evaluate(async (host, options) => {
    const viewer = host as VellumViewerElement;
    Object.assign(viewer, options);
    await viewer.updateComplete;
  }, options);
}

async function formValues(viewer: Locator) {
  return viewer.evaluate(async (host) => {
    const fields = await (host as VellumViewerElement).getEngine().getFormFields(0);
    return {
      name: fields.find((field) => field.name === "applicant_name")?.value,
      agreed: fields.find((field) => field.name === "agree_terms")?.checked,
    };
  });
}

test("disableForms hides controls and rejects keyboard input and late changes to PDF fields (#1152)", async ({
  page,
}) => {
  const viewer = await openDocument(page, acroform);
  const layer = viewer.locator(".form-layer");
  const name = layer.locator(applicant);
  const agree = layer.locator(agreement);
  await expect(layer).toBeVisible();
  await name.fill("Before");
  await expect(name).toBeFocused();
  await expect.poll(() => formValues(viewer)).toEqual({ name: "Before", agreed: false });

  // Keep the original controls to simulate a change queued before the layer was hidden.
  const controls = await layer.evaluateHandle(
    (el, selectors) => {
      const name = el.querySelector<HTMLInputElement>(selectors.applicant);
      const agree = el.querySelector<HTMLInputElement>(selectors.agreement);
      if (!name || !agree) throw new Error("Missing AcroForm controls");
      return { name, agree };
    },
    { applicant, agreement },
  );
  await configure(viewer, { disableForms: true });
  await expect(layer).toHaveCSS("display", "none");
  await expect(name).toBeHidden();
  await expect(agree).toBeHidden();
  await page.keyboard.type("123");
  await page.keyboard.press("Tab");
  await expect(viewer.locator(".form-layer :focus")).toHaveCount(0);
  await controls.evaluate(({ name, agree }) => {
    name.value = "Late";
    agree.checked = true;
    for (const field of [name, agree]) field.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await controls.dispose();
  expect(await formValues(viewer)).toEqual({ name: "Before", agreed: false });

  await configure(viewer, { disableForms: false });
  await expect(name).toBeVisible();
  await expect(name).toHaveValue("Before");
  await expect(agree).not.toBeChecked();
  await name.fill("After");
  await agree.check();
  await expect.poll(() => formValues(viewer)).toEqual({ name: "After", agreed: true });
});

async function dragTitle(page: Page, span: Locator) {
  await span.scrollIntoViewIfNeeded();
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  const box = await span.boundingBox();
  if (!box) throw new Error("Missing PDF title");
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + 3, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.7, y, { steps: 10 });
  await page.mouse.up();
  return page.evaluate(() => window.getSelection()?.toString().trim());
}

test("disableTextSelection changes actual drag selection on the already rendered PDF (#1152)", async ({
  page,
}) => {
  const viewer = await openDocument(page);
  const span = viewer.locator(title).first();
  const layer = viewer.locator('.page-slot[data-page="0"] .text-layer');
  for (const disabled of [false, true, false]) {
    await configure(viewer, { disableTextSelection: disabled });
    const select = await layer.evaluate((el) => {
      const style = getComputedStyle(el);
      return style.userSelect || style.getPropertyValue("-webkit-user-select");
    });
    expect(select).toBe(disabled ? "none" : "text");
    const selected = await dragTitle(page, span);
    if (disabled) expect(selected).toBe("");
    else expect(selected).toMatch(/ellum|한글/);
  }
});

async function draw(page: Page, viewer: Locator, top: number, onDraft?: () => Promise<void>) {
  const layer = viewer.locator('.page-slot[data-page="0"] .annotation-layer');
  const box = await layer.boundingBox();
  if (!box) throw new Error("Missing annotation layer");
  await page.mouse.move(box.x + box.width * 0.16, box.y + box.height * top);
  await page.mouse.down();
  try {
    await page.mouse.move(box.x + box.width * 0.45, box.y + box.height * (top + 0.06), {
      steps: 6,
    });
    await onDraft?.();
  } finally {
    await page.mouse.up();
  }
}

test("an empty or cancelled rectangle does not consume the drawing tool (#1152)", async ({
  page,
}) => {
  const viewer = await openDocument(page);
  await annotate(viewer);
  const rectangle = viewer.locator('button[data-tool="rectangle"]');
  const layer = viewer.locator('.page-slot[data-page="0"] .annotation-layer');
  await rectangle.click();
  await layer.click({ position: { x: 100, y: 100 } });
  await expect(rectangle).toHaveAttribute("aria-pressed", "true");
  await layer.evaluate((el) => {
    el.addEventListener(
      "pointerdown",
      (event) => {
        (el as HTMLElement).dataset.drawingPointer = String((event as PointerEvent).pointerId);
      },
      { once: true },
    );
  });
  await draw(page, viewer, 0.09, async () => {
    await expect(layer.locator(".annot-draft")).toBeVisible();
    await layer.dispatchEvent("pointercancel", {
      pointerId: Number(await layer.getAttribute("data-drawing-pointer")),
      pointerType: "mouse",
    });
    await expect(layer.locator(".annot-draft")).toHaveCount(0);
  });
  await expect(rectangle).toHaveAttribute("aria-pressed", "true");
  await draw(page, viewer, 0.18);
  await expect(layer.locator(".annot-item")).toHaveCount(1);
});

test("rectangle returns to Select after one use unless keepSelectedTool is enabled (#1152)", async ({
  page,
}) => {
  const viewer = await openDocument(page);
  await annotate(viewer);
  const rectangle = viewer.locator('button[data-tool="rectangle"]');
  const select = viewer.locator('button[data-tool="select"]');
  const shapes = viewer.locator('.annot-item[data-annot-type="rectangle"]');
  await rectangle.click();
  await draw(page, viewer, 0.09);
  await expect(shapes).toHaveCount(1);
  await expect(select).toHaveAttribute("aria-pressed", "true");
  await expect(rectangle).toHaveAttribute("aria-pressed", "false");

  await configure(viewer, { keepSelectedTool: true });
  await rectangle.click();
  await draw(page, viewer, 0.18);
  await expect(shapes).toHaveCount(2);
  await expect(rectangle).toHaveAttribute("aria-pressed", "true");
  await draw(page, viewer, 0.27);
  await expect(shapes).toHaveCount(3);
  await expect(rectangle).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await expect(select).toHaveAttribute("aria-pressed", "true");
});

async function expectColors(mark: Locator, fill: string, outline: string, percent: number) {
  // Engines serialize the computed color-mix() in different color spaces.
  const expected = await mark.evaluate(
    (el, colors) => {
      const reference = el.ownerDocument.createElement("div");
      reference.style.backgroundColor = `color-mix(in srgb, ${colors.fill} ${colors.percent}%, transparent)`;
      reference.style.borderColor = colors.outline;
      el.ownerDocument.body.append(reference);
      const { backgroundColor, borderTopColor } = getComputedStyle(reference);
      reference.remove();
      return { backgroundColor, borderTopColor };
    },
    { fill, outline, percent },
  );
  await expect(mark).toBeVisible();
  await expect(mark).toHaveCSS("background-color", expected.backgroundColor);
  await expect(mark).toHaveCSS("border-top-color", expected.borderTopColor);
  await expect(mark).toHaveCSS("border-top-style", "dashed");
}

test("redaction colors apply to the draft and update pending marks on screen (#1152)", async ({
  page,
}) => {
  const viewer = await openDocument(page);
  await configure(viewer, { redactionFillColor: "#00ff00", redactionOutlineColor: "#0000ff" });
  await annotate(viewer);
  await viewer.locator('button[data-tool="redact"]').click();
  await draw(page, viewer, 0.14, () =>
    expectColors(viewer.locator(".annot-draft.redact"), "#00ff00", "#0000ff", 28),
  );
  const mark = viewer.locator(".annot-redact");
  await expectColors(mark, "#00ff00", "#0000ff", 22);
  await configure(viewer, { redactionFillColor: "#ff0000", redactionOutlineColor: "#008800" });
  await expectColors(mark, "#ff0000", "#008800", 22);
});

test("disableContextMenu cancels right-click only while enabled (#1152)", async ({ page }) => {
  const viewer = await openDocument(page);
  const span = viewer.locator(title).first();
  for (const disabled of [false, true, false]) {
    await configure(viewer, { disableContextMenu: disabled });
    const event = await viewer.evaluateHandle((host) => {
      const result = { menu: null as Event | null };
      host.addEventListener(
        "contextmenu",
        (e) => {
          result.menu = e;
        },
        { once: true, capture: true },
      );
      return result;
    });
    await span.click({ button: "right" });
    expect(await event.evaluate(({ menu }) => menu?.defaultPrevented)).toBe(disabled);
    await event.dispose();
  }
});
