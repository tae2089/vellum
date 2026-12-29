import path from "node:path";
import { expect, type Locator, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { annotate, openComments } from "../more-menu";
import { replaceDocument } from "./replace-document";

const PDF = path.resolve("tests/fixtures/acroform-sample.pdf");

async function prepareHistory(viewer: Locator) {
  return viewer.evaluateHandle(async (el) => {
    const host = el as VellumViewerElement;
    const engine = host.getEngine();
    // One visible note and one undone addition leave all three commands available.
    for (const index of [0, 1]) {
      await engine.addAnnotation({
        id: `ime-note-${index}`,
        pageIndex: 0,
        rect: { x: 0.15 + index * 0.1, y: 0.4, width: 0.04, height: 0.04 },
        color: { r: 255, g: 215, b: 0, a: 255 },
        author: null,
        createdAt: null,
        kind: { type: "note", contents: "Note" },
      });
    }
    await engine.undo();
    await host.syncAnnotations();

    const calls = { remove: 0, undo: 0, redo: 0 };
    const { removeAnnotation, undo, redo } = engine;
    engine.removeAnnotation = (id) => {
      calls.remove++;
      return removeAnnotation.call(engine, id);
    };
    engine.undo = () => {
      calls.undo++;
      return undo.call(engine);
    };
    engine.redo = () => {
      calls.redo++;
      return redo.call(engine);
    };
    return {
      snapshot: async () => ({
        annotations: (await engine.listAnnotations()).length,
        history: await engine.getHistoryState(),
        calls: { ...calls },
      }),
      restore() {
        Object.assign(engine, { removeAnnotation, undo, redo });
      },
    };
  });
}

async function composeWithEditKeys(input: Locator) {
  await input.focus();
  const result = await input.evaluate((field: HTMLInputElement) => {
    const options = { bubbles: true, composed: true };
    field.dispatchEvent(new CompositionEvent("compositionstart", options));
    const data = "한";
    field.dispatchEvent(new CompositionEvent("compositionupdate", { ...options, data }));
    field.value = data;
    field.dispatchEvent(
      new InputEvent("input", {
        ...options,
        inputType: "insertCompositionText",
        isComposing: true,
        data,
      }),
    );
    let prevented = 0;
    for (const legacy of [false, true]) {
      for (const shortcut of [
        { key: "Delete" },
        { key: "Backspace" },
        { key: "z", ctrlKey: true },
        { key: "z", metaKey: true },
        { key: "z", ctrlKey: true, shiftKey: true },
        { key: "z", metaKey: true, shiftKey: true },
        { key: "y", ctrlKey: true },
      ]) {
        const event = new KeyboardEvent("keydown", {
          ...options,
          ...shortcut,
          cancelable: true,
          isComposing: !legacy,
        });
        if (legacy) Object.defineProperty(event, "keyCode", { value: 229 });
        if (!field.dispatchEvent(event)) prevented++;
      }
    }
    field.dispatchEvent(new CompositionEvent("compositionend", { ...options, data }));
    // Keep composition data inside the page, even on assertion failure.
    return { prevented, focused: field.matches(":focus") };
  });
  expect(result).toEqual({ prevented: 0, focused: true });
}

for (const target of ["annotation reply", "AcroForm field"]) {
  test(`Korean composition in an ${target} leaves document edit shortcuts untouched (#1190)`, async ({
    page,
  }) => {
    await page.goto("/");
    const viewer = page.locator("vellum-viewer");
    await replaceDocument(viewer, PDF);
    const field = viewer.locator('input[data-field-name="applicant_name"]');
    await expect(field).toBeVisible({ timeout: 15_000 });
    const probe = await prepareHistory(viewer);
    const snapshot = () => probe.evaluate((state) => state.snapshot());
    const notes = viewer.locator(".annot-note");
    try {
      await openComments(viewer);
      await viewer.locator('[data-action="jump-annotation"]').click();
      for (const action of ["delete", "undo", "redo"]) {
        await expect(viewer.locator(`button[data-action="${action}"]`)).toBeEnabled();
      }
      const initial = await snapshot();
      expect(initial).toEqual({
        annotations: 1,
        history: { canUndo: true, canRedo: true },
        calls: { remove: 0, undo: 0, redo: 0 },
      });
      await composeWithEditKeys(
        target === "annotation reply" ? viewer.locator(".reply-input") : field,
      );
      expect(await snapshot()).toEqual(initial);
      await expect(viewer.locator(".annot-note.selected")).toHaveCount(1);

      await annotate(viewer);
      const toolbar = viewer.locator('button[data-tool="select"]');
      await toolbar.focus();
      await expect(toolbar).toBeFocused();
      await page.keyboard.press("Delete");
      await expect(notes).toHaveCount(0);
      expect((await snapshot()).calls).toEqual({ remove: 1, undo: 0, redo: 0 });
      await page.keyboard.press("ControlOrMeta+z");
      await expect(notes).toHaveCount(1);
      expect((await snapshot()).calls).toEqual({ remove: 1, undo: 1, redo: 0 });
      await page.keyboard.press("ControlOrMeta+Shift+z");
      await expect(notes).toHaveCount(0);
      expect((await snapshot()).calls).toEqual({ remove: 1, undo: 1, redo: 1 });
    } finally {
      await probe.evaluate((state) => state.restore());
      await probe.dispose();
    }
  });
}
