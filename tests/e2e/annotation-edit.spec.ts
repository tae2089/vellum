import { expect, type Locator, type Page, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { buildTextPdf } from "../../scripts/perf-bench-fixtures.mjs";
import { annotate, openComments } from "../more-menu";
import { replaceDocument } from "./replace-document";

type TextTool = "note" | "freeText";
const author = "Reviewer A";
const originalText = "First review";
const revisedText = "검토 완료";
const editButton = 'button[data-action="edit-annotation"]';
const dialog = "dialog.annotation-editor";

test.use({ viewport: { width: 1600, height: 1000 } });

async function click(button: Locator) {
  await expect(button).toBeVisible();
  await expect(button).toBeEnabled();
  await button.click();
}

async function permissions(
  viewer: Locator,
  currentUser: string,
  readOnly = false,
  restrictToOwnAuthor = false,
) {
  await viewer.evaluate(
    async (host, options) => {
      const viewer = host as VellumViewerElement;
      Object.assign(viewer, options);
      await viewer.updateComplete;
    },
    { currentUser, readOnly, restrictToOwnAuthor },
  );
}

async function annotations(viewer: Locator) {
  return viewer.evaluate(async (host) => {
    const engine = (host as VellumViewerElement).getEngine();
    const list = await engine.listAnnotations();
    return list.sort((a, b) => a.id.localeCompare(b.id));
  });
}

type Marks = Awaited<ReturnType<typeof annotations>>;

function byId(list: Marks, id: string) {
  const item = list.find((item) => item.id === id);
  if (!item) throw new Error("Missing annotation");
  return item;
}

async function expectText(mark: Locator, tool: TextTool, value: string) {
  if (tool === "note") await expect(mark).toHaveAttribute("data-contents", value);
  else await expect(mark).toHaveText(value);
}

async function create(viewer: Locator, tool: TextTool, text: string, x: number, y: number) {
  await annotate(viewer);
  await click(viewer.locator(`button[data-tool="${tool}"]`));
  const input = viewer.locator(".note-input");
  await expect(input).toHaveValue("");
  await input.fill(text);
  const layer = viewer.locator('.annotation-layer[data-page="0"]');
  await layer.click({ position: { x, y } });
  await expect(layer).toHaveAttribute("data-tool", "select");
  const mark = layer.locator(`[data-annot-type="${tool}"]`);
  await expectText(mark, tool, text);
  const id = await mark.getAttribute("data-annot-id");
  if (!id) throw new Error("Missing annotation ID");
  expect(byId(await annotations(viewer), id)).toMatchObject({
    id,
    author,
    pageIndex: 0,
    kind: tool === "note" ? { type: tool, contents: text } : { type: tool, text },
  });
  return { layer, mark, id, tool, viewer };
}

type Target = Awaited<ReturnType<typeof create>>;

async function open(page: Page, tool: TextTool) {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await replaceDocument(viewer, {
    name: "review.pdf",
    mimeType: "application/pdf",
    buffer: buildTextPdf(2),
  });
  await permissions(viewer, author);
  return create(viewer, tool, originalText, 128, 150);
}

async function addReview({ viewer, id }: Target) {
  await openComments(viewer);
  const row = viewer.locator(`[data-review-id="${id}"]`);
  await row.locator(".reply-input").fill("Please check");
  await click(row.locator('[data-action="submit-reply"]'));
  await expect(row.locator(".review-reply")).toContainText("Please check");
  await row.locator('[data-action="set-status"]').selectOption("accepted");
  await expect.poll(async () => byId(await annotations(viewer), id).status).toBe("accepted");
  return row;
}

async function undoRedo(viewer: Locator, before: Marks, after: Marks) {
  await annotate(viewer);
  await click(viewer.locator('button[data-action="undo"]'));
  await expect.poll(() => annotations(viewer)).toEqual(before);
  await click(viewer.locator('button[data-action="redo"]'));
  await expect.poll(() => annotations(viewer)).toEqual(after);
  await expect(viewer.locator('button[data-action="redo"]')).toBeDisabled();
}

async function edit(target: Target, route: "toolbar" | "double-click", apply: boolean) {
  const { mark, viewer } = target;
  if (route === "toolbar") {
    await mark.click();
    await expect(mark).toHaveClass(/\bselected\b/);
    await click(viewer.locator(editButton));
  } else {
    await mark.dblclick();
  }
  const editor = viewer.locator(dialog);
  const text = editor.locator("textarea");
  await expect(text).toHaveValue(originalText);
  await text.fill(apply ? revisedText : "Discard this draft");
  await viewer.evaluate((el) => (el as VellumViewerElement).syncAnnotations());
  await expect(text).toHaveValue(apply ? revisedText : "Discard this draft");
  const action = apply ? "apply-annotation-edit" : "cancel-annotation-edit";
  await click(editor.locator(`[data-action="${action}"]`));
  await expect(editor).toBeHidden();
  await expectText(mark, target.tool, apply ? revisedText : originalText);
}

async function drag(page: Page, mark: Locator) {
  const box = await mark.boundingBox();
  if (!box) throw new Error("Missing annotation bounds");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 48, y + 32, { steps: 8 });
  await page.mouse.up();
}

async function position({ layer, mark }: Target) {
  const pageBox = await layer.boundingBox();
  const box = await mark.boundingBox();
  if (!pageBox || !box) throw new Error("Missing annotation bounds");
  return {
    x: box.x - pageBox.x,
    y: box.y - pageBox.y,
    width: pageBox.width,
    height: pageBox.height,
  };
}

async function expectMove(
  target: Target,
  from: Awaited<ReturnType<typeof position>>,
  before: Marks,
  dx: number,
  dy: number,
) {
  await expect
    .poll(async () => {
      const pos = await position(target);
      return [Math.round(pos.x - from.x), Math.round(pos.y - from.y)];
    })
    .toEqual([dx, dy]);
  const after = await annotations(target.viewer);
  const old = byId(before, target.id).rect;
  const rect = byId(after, target.id).rect;
  expect((rect.x - old.x) * from.width).toBeCloseTo(dx, 1);
  expect((rect.y - old.y) * from.height).toBeCloseTo(dy, 1);
  // Only the selected annotation's position may change.
  expect(after).toEqual(
    before.map((item) =>
      item.id === target.id ? { ...item, rect: { ...item.rect, x: rect.x, y: rect.y } } : item,
    ),
  );
  return after;
}

for (const tool of ["note", "freeText"] as const) {
  test(`${tool} edits, drags and keyboard moves have separate undo steps (#1269)`, async ({
    page,
  }) => {
    const target = await open(page, tool);
    const { viewer, mark, id } = target;
    // Re-enter the same tool, then switch to the other text tool. Neither
    // input should contain the text that was already placed on the page.
    await annotate(viewer);
    await click(viewer.locator(`button[data-tool="${tool}"]`));
    await expect(viewer.locator(".note-input")).toHaveValue("");
    const second = await create(
      viewer,
      tool === "note" ? "freeText" : "note",
      "Second review",
      360,
      242,
    );
    expect(second.id).not.toBe(id);
    const review = await addReview(target);
    const before = await annotations(viewer);
    expect(before).toHaveLength(3);
    expect(before.find((item) => item.inReplyTo === id)?.kind).toMatchObject({
      type: "note",
      contents: "Please check",
    });

    await edit(target, tool === "note" ? "toolbar" : "double-click", false);
    expect(await annotations(viewer)).toEqual(before);
    await edit(target, tool === "note" ? "double-click" : "toolbar", true);
    await expect(review.locator(".review-preview")).toContainText(revisedText);
    const edited = await annotations(viewer);
    const patch = tool === "note" ? { contents: revisedText } : { text: revisedText };
    expect(edited).toEqual(
      before.map((item) => (item.id === id ? { ...item, kind: { ...item.kind, ...patch } } : item)),
    );
    await undoRedo(viewer, before, edited);

    await mark.click();
    await expect(mark).toHaveClass(/\bselected\b/);
    const start = await position(target);
    await drag(page, mark);
    const moved = await expectMove(target, start, edited, 48, 32);
    await undoRedo(viewer, edited, moved);

    // Click for focus. Send actual page keys to catch accidental navigation
    // to the second PDF page when the annotation should handle an arrow.
    await mark.click();
    await expect(mark).toHaveClass(/\bselected\b/);
    const mousePosition = await position(target);
    await page.keyboard.press("ArrowRight");
    const onePixel = await expectMove(target, mousePosition, moved, 1, 0);
    const keyPosition = await position(target);
    await page.keyboard.press("Shift+ArrowDown");
    const tenPixels = await expectMove(target, keyPosition, onePixel, 0, 10);
    expect(
      await viewer.evaluate((el) => (el as VellumViewerElement).getEngine().getState().currentPage),
    ).toBe(1);
    await undoRedo(viewer, onePixel, tenPixels);
    await expect(review.locator(".review-reply")).toContainText("Please check");
    await expect(review.locator('[data-action="set-status"]')).toHaveValue("accepted");
    await expectText(mark, tool, revisedText);
    await expectText(second.mark, second.tool, "Second review");
  });

  test(`${tool} respects readOnly and restrictToOwnAuthor changes (#1269)`, async ({ page }) => {
    const target = await open(page, tool);
    const { viewer, mark } = target;
    const initial = await annotations(viewer);
    for (const [user, readOnly, own] of [
      [author, true, false],
      ["Reviewer B", false, true],
    ] as const) {
      await permissions(viewer, user, readOnly, own);
      await mark.click();
      const editControl = viewer.locator(editButton);
      if (await editControl.isVisible()) await expect(editControl).toBeDisabled();
      await mark.dblclick();
      await expect(viewer.locator(dialog)).toBeHidden();
      await drag(page, mark);
      await mark.click();
      await page.keyboard.press("Shift+ArrowDown");
      expect(await annotations(viewer)).toEqual(initial);
      await expectText(mark, tool, originalText);
    }
    // The author can still edit the same object while the restriction is on.
    await permissions(viewer, author, false, true);
    await edit(target, "toolbar", true);
    expect(byId(await annotations(viewer), target.id).author).toBe(author);
  });
}

test("keeping the creation tool clears used text, canceled moves and unchanged text keep history (#1269)", async ({
  page,
}) => {
  const target = await open(page, "note");
  const { viewer, mark, layer } = target;
  await viewer.evaluate(async (el) => {
    const host = el as VellumViewerElement;
    host.keepSelectedTool = true;
    await host.updateComplete;
  });
  await annotate(viewer);
  await viewer.locator('button[data-tool="freeText"]').click();
  const input = viewer.locator(".note-input");
  await input.fill("New label");
  await layer.click({ position: { x: 310, y: 200 } });
  await expect(input).toHaveValue("");
  await expect(layer.locator('[data-annot-type="freeText"]')).toHaveText("New label");
  await viewer.locator('button[data-tool="select"]').click();
  await viewer.locator('button[data-action="undo"]').click();
  const redo = viewer.locator('button[data-action="redo"]');
  await expect(redo).toBeEnabled();
  const initial = await annotations(viewer);
  await mark.dblclick();
  await viewer.locator('[data-action="apply-annotation-edit"]').click();
  await expect(viewer.locator(dialog)).toBeHidden();
  await mark.dispatchEvent("pointerdown", {
    pointerId: 12,
    button: 0,
    pointerType: "pen",
    clientX: 140,
    clientY: 165,
  });
  await mark.dispatchEvent("pointermove", {
    pointerId: 12,
    pointerType: "pen",
    clientX: 172,
    clientY: 208,
  });
  await expect(layer.locator(".annotation-ghost")).toBeVisible();
  await mark.dispatchEvent("pointercancel", { pointerId: 12, pointerType: "pen" });
  await mark.dispatchEvent("pointerup", {
    pointerId: 12,
    pointerType: "pen",
    clientX: 172,
    clientY: 208,
  });
  await expect(layer.locator(".annotation-ghost")).toHaveCount(0);
  await expect(redo).toBeEnabled();
  expect(await annotations(viewer)).toEqual(initial);
  await mark.click();
  const start = await position(target);
  const handle = layer.locator(".annotation-move");
  await handle.focus();
  await handle.evaluate((el) => {
    for (let i = 0; i < 5; i++)
      el.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowDown",
          bubbles: true,
          composed: true,
          cancelable: true,
        }),
      );
  });
  await expectMove(target, start, initial, 0, 5);
  await expect(redo).toBeDisabled();
});
