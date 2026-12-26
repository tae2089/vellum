import { expect, type Locator, type Page, test } from "@playwright/test";
import type {
  ContentEditCommand,
  NormalizedRect,
  PdfTextObjectInfo,
} from "../../packages/core/src/index.js";
import type { VellumContentEditOverlayElement } from "../../packages/ui/src/components/content-edit-overlay.js";
import { loadDemoComponents } from "./load-demo-components";

const firstRect = { left: 0.08, top: 0.44, width: 0.25, height: 0.3 };
const secondRect = { left: 0.56, top: 0.46, width: 0.29, height: 0.35 };
const firstDraft = { left: 0.12, top: 0.52, width: 0.24, height: 0.36 };
const secondDraft = { left: 0.63, top: 0.58, width: 0.22, height: 0.27 };

async function mount(page: Page, layout: "two-pages" | "one-page") {
  await page.goto("/");
  await loadDemoComponents(page, "vellum-content-edit-overlay");
  const separate = layout === "two-pages";
  const rightPage = separate ? 1 : 0;
  const rightText = separate ? 1 : 2;
  const rightImage = separate ? 3 : 4;
  const leftTitle = separate ? "P1-ONE" : "AAA";
  const rightTitle = separate ? "P2-ONE" : "BBB";
  const recorder = await page.evaluateHandle(
    async ({ leftTitle, rightTitle, rightPage, rightText, rightImage, firstRect, secondRect }) => {
      const overlay = document.createElement(
        "vellum-content-edit-overlay",
      ) as VellumContentEditOverlayElement;
      overlay.textObjects = [
        { pageIndex: 0, objectIndex: 1, text: leftTitle, left: firstRect.left },
        { pageIndex: rightPage, objectIndex: rightText, text: rightTitle, left: secondRect.left },
      ].map<PdfTextObjectInfo>(({ left, ...target }) => ({
        ...target,
        rect: { left, top: 0.1, width: 0.25, height: 0.18 },
        fontSize: 14,
        matrix: [1, 0, 0, 1, 0, 0],
      }));
      overlay.imageObjects = [
        { pageIndex: 0, objectIndex: 3, rect: firstRect, pixelWidth: 300, pixelHeight: 200 },
        {
          pageIndex: rightPage,
          objectIndex: rightImage,
          rect: secondRect,
          pixelWidth: 480,
          pixelHeight: 320,
        },
      ];
      const events: { action: string; detail: ContentEditCommand }[] = [];
      for (const action of ["text", "image", "undo", "redo"]) {
        overlay.addEventListener(`vellum-content-edit-${action}`, (event) => {
          const { detail } = event as CustomEvent<ContentEditCommand>;
          events.push({ action, detail: structuredClone(detail) });
        });
      }
      document.body.replaceChildren(overlay);
      await overlay.updateComplete;
      return { overlay, events };
    },
    { leftTitle, rightTitle, rightPage, rightText, rightImage, firstRect, secondRect },
  );
  const host = page.locator("vellum-content-edit-overlay");
  const button = (action: string) => host.locator(`button[data-action="${action}"]`);
  const box = (kind: "text" | "image", pageIndex: number, index: number) =>
    host.locator(`button[data-${kind}-obj="${index}"][data-page-index="${pageIndex}"]`);
  const selected = async (box: Locator) => {
    await expect(host.locator('.obj-box[data-selected="true"]')).toHaveCount(1);
    await expect(box).toHaveAttribute("data-selected", "true");
    await expect(box).toHaveCSS("border-top-style", "solid");
  };
  const leftTextBox = box("text", 0, 1);
  const rightTextBox = box("text", rightPage, rightText);
  const checkText = async (left: string, right: string) => {
    await expect(leftTextBox).toHaveAttribute("title", left);
    await expect(rightTextBox).toHaveAttribute("title", right);
    expect(
      await recorder.evaluate(({ overlay }) => overlay.textObjects.map((item) => item.text)),
    ).toEqual([left, right]);
  };
  const checkImages = async (left: NormalizedRect, right: NormalizedRect) => {
    expect(
      await recorder.evaluate(({ overlay }) => overlay.imageObjects.map((item) => item.rect)),
    ).toEqual([left, right]);
  };
  return {
    leftTextBox,
    rightTextBox,
    leftImageBox: box("image", 0, 3),
    rightImageBox: box("image", rightPage, rightImage),
    text: host.locator('[data-editor="text"] input'),
    coords: host.locator('[data-editor="image"] input'),
    applyText: button("apply-text"),
    applyImage: button("apply-image"),
    undo: button("edit-undo"),
    redo: button("edit-redo"),
    selected,
    checkText,
    checkImages,
    events: () => recorder.evaluate(({ events }) => events),
  };
}

function coordinates({ left, top, width, height }: NormalizedRect) {
  return [left, top, width, height].map(String);
}

async function enterRect(inputs: Locator, rect: NormalizedRect) {
  for (const [index, value] of coordinates(rect).entries()) {
    const field = inputs.nth(index);
    await field.fill(value);
    await field.press("Tab");
  }
}

async function expectRect(inputs: Locator, rect: NormalizedRect) {
  for (const [index, value] of coordinates(rect).entries()) {
    await expect(inputs.nth(index)).toHaveValue(value);
  }
}

test("text selection, apply, undo and redo target only the chosen page at object 1 (#1361)", async ({
  page,
}) => {
  const ui = await mount(page, "two-pages");
  await ui.rightTextBox.click();
  await ui.selected(ui.rightTextBox);
  await expect(ui.text).toHaveValue("P2-ONE");
  await ui.text.fill("Z");
  await ui.applyText.press("Enter");
  await ui.selected(ui.rightTextBox);
  await ui.checkText("P1-ONE", "Z");

  await ui.undo.click();
  await ui.selected(ui.rightTextBox);
  await expect(ui.text).toHaveValue("P2-ONE");
  await ui.checkText("P1-ONE", "P2-ONE");
  await ui.redo.press("Space");
  await ui.selected(ui.rightTextBox);
  await expect(ui.text).toHaveValue("Z");
  await ui.checkText("P1-ONE", "Z");

  await ui.leftTextBox.press("Enter");
  await ui.text.fill("P1 draft");
  await ui.undo.click();
  await ui.selected(ui.leftTextBox);
  await expect(ui.text).toHaveValue("P1 draft");
  await ui.checkText("P1-ONE", "P2-ONE");
  await ui.redo.click();
  await ui.selected(ui.leftTextBox);
  await expect(ui.text).toHaveValue("P1 draft");
  await ui.checkText("P1-ONE", "Z");
  const detail = {
    kind: "replace-text",
    pageIndex: 1,
    objectIndex: 1,
    before: "P2-ONE",
    after: "Z",
  };
  expect(await ui.events()).toEqual(
    ["text", "undo", "redo", "undo", "redo"].map((action) => ({ action, detail })),
  );
});

test("image selection and history target the correct rectangle at a repeated index (#1361)", async ({
  page,
}) => {
  const ui = await mount(page, "two-pages");
  await ui.rightImageBox.press("Enter");
  await ui.selected(ui.rightImageBox);
  await expectRect(ui.coords, secondRect);
  await enterRect(ui.coords, secondDraft);
  await ui.applyImage.click();
  await ui.selected(ui.rightImageBox);
  await ui.checkImages(firstRect, secondDraft);

  await ui.undo.press("Space");
  await ui.selected(ui.rightImageBox);
  await expectRect(ui.coords, secondRect);
  await ui.checkImages(firstRect, secondRect);
  await ui.redo.click();
  await ui.selected(ui.rightImageBox);
  await expectRect(ui.coords, secondDraft);
  await ui.checkImages(firstRect, secondDraft);

  await ui.leftImageBox.click();
  await enterRect(ui.coords, firstDraft);
  await ui.undo.click();
  await ui.selected(ui.leftImageBox);
  await expectRect(ui.coords, firstDraft);
  await ui.checkImages(firstRect, secondRect);
  await ui.redo.click();
  await ui.selected(ui.leftImageBox);
  await expectRect(ui.coords, firstDraft);
  await ui.checkImages(firstRect, secondDraft);
  const detail = {
    kind: "transform-image",
    pageIndex: 1,
    objectIndex: 3,
    before: secondRect,
    after: secondDraft,
  };
  expect(await ui.events()).toEqual(
    ["image", "undo", "redo", "undo", "redo"].map((action) => ({ action, detail })),
  );
});

test("applying BBB just after undoing an edit to AAA leaves BBB intact (#1362)", async ({
  page,
}) => {
  const ui = await mount(page, "one-page");
  await ui.leftTextBox.click();
  await ui.text.fill("AAA updated");
  await ui.applyText.click();
  await ui.rightTextBox.press("Space");
  await expect(ui.text).toHaveValue("BBB");
  await ui.undo.click();
  await ui.selected(ui.rightTextBox);
  await expect(ui.text).toHaveValue("BBB");
  await ui.applyText.click();
  await ui.checkText("AAA", "BBB");
});

test("a draft for BBB survives undo and redo on AAA and applies to BBB only (#1362)", async ({
  page,
}) => {
  const ui = await mount(page, "one-page");
  await ui.leftTextBox.press("Enter");
  await ui.text.fill("AAA updated");
  await ui.applyText.click();
  await ui.rightTextBox.click();
  await ui.text.fill("BBB draft");
  await ui.undo.press("Enter");
  await ui.selected(ui.rightTextBox);
  await expect(ui.text).toHaveValue("BBB draft");
  await ui.checkText("AAA", "BBB");
  await ui.redo.click();
  await ui.selected(ui.rightTextBox);
  await expect(ui.text).toHaveValue("BBB draft");
  await ui.checkText("AAA updated", "BBB");
  await ui.applyText.press("Space");
  await ui.checkText("AAA updated", "BBB draft");
  const detail = {
    kind: "replace-text",
    pageIndex: 0,
    objectIndex: 1,
    before: "AAA",
    after: "AAA updated",
  };
  expect(await ui.events()).toEqual([
    ...["text", "undo", "redo"].map((action) => ({ action, detail })),
    { action: "text", detail: { ...detail, objectIndex: 2, before: "BBB", after: "BBB draft" } },
  ]);
});

test("pending coordinates survive another image's history and apply to the selected image (#1362)", async ({
  page,
}) => {
  const ui = await mount(page, "one-page");
  await ui.leftImageBox.click();
  await enterRect(ui.coords, firstDraft);
  await ui.applyImage.press("Enter");
  await ui.rightImageBox.press("Space");
  await enterRect(ui.coords, secondDraft);
  await ui.undo.click();
  await ui.selected(ui.rightImageBox);
  await expectRect(ui.coords, secondDraft);
  await ui.checkImages(firstRect, secondRect);
  await ui.redo.press("Enter");
  await ui.selected(ui.rightImageBox);
  await expectRect(ui.coords, secondDraft);
  await ui.checkImages(firstDraft, secondRect);
  await ui.applyImage.click();
  await ui.checkImages(firstDraft, secondDraft);
  const detail = {
    kind: "transform-image",
    pageIndex: 0,
    objectIndex: 3,
    before: firstRect,
    after: firstDraft,
  };
  expect(await ui.events()).toEqual([
    ...["image", "undo", "redo"].map((action) => ({ action, detail })),
    {
      action: "image",
      detail: { ...detail, objectIndex: 4, before: secondRect, after: secondDraft },
    },
  ]);
});
