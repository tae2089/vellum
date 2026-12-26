import path from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { getMessages } from "../../packages/core/src/i18n.js";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { confirmViewerAction } from "./confirm-viewer-action";
import { mountWorkspace } from "./mount-workspace";
import { replaceDocument } from "./replace-document";

const PDF = path.resolve("tests/fixtures/korean-sample.pdf");
const ui = getMessages("en").ui;
const ids = ["left-box", "right-box"];

async function openWorkspace(page: Page) {
  const ws = await mountWorkspace(page);
  const viewer = ws.locator('vellum-viewer[data-pane="primary"]');
  const errors = await ws.evaluateHandle((el) => {
    const details: { code: string; message: string }[] = [];
    el.addEventListener("viewer-error", (event) => {
      // A nested viewer can also emit a composed error.
      if (event.composedPath()[0] === el) details.push((event as CustomEvent).detail);
    });
    return details;
  });
  await replaceDocument(viewer, PDF);
  const tabs = ws.locator(".tab-bar");
  const original = tabs.getByText("Document 1", { exact: true });
  const blank = tabs.getByText("Document 2", { exact: true });
  const add = tabs.locator('[data-action="add-tab"]');
  const count = viewer.locator(".page-input + span");
  const title = viewer.locator('.page-slot[data-page="0"] .text-layer');
  await expect(count).toHaveText("/ 2");
  await expect(title).toContainText("Vellum 한글 PDF");

  async function expectNotice(
    reason: "save" | "restore-annotations",
    whileVisible?: () => Promise<void>,
  ) {
    const notice = ws.locator(`.workspace-notice[role="alert"][data-reason="${reason}"]`);
    const message = reason === "save" ? ui.workspaceSaveFailed : ui.workspaceRestoreIncomplete;
    const code = reason === "save" ? "PAGE_OPERATION_FAILED" : "ANNOTATION_FAILED";
    await expect(notice).toBeVisible();
    await expect(notice).toContainText("Document 1");
    await expect(notice).toContainText(message);
    await expect(notice).not.toContainText("Simulated");
    expect(await errors.jsonValue()).toEqual([{ code, message }]);
    await whileVisible?.();
    await notice.locator("button").click();
    await expect(ws.locator(".workspace-notice")).toHaveCount(0);
  }

  return { ws, viewer, errors, original, blank, add, expectNotice };
}

async function annotationIds(viewer: Locator) {
  return viewer.evaluate(async (el) => {
    const annotations = await (el as VellumViewerElement).getEngine().listAnnotations();
    return annotations.map(({ id }) => id).sort();
  });
}

async function expectBothAnnotations(viewer: Locator) {
  await expect(viewer.locator(".annot-item[data-annot-id]")).toHaveCount(ids.length);
  for (const id of ids) await expect(viewer.locator(`[data-annot-id="${id}"]`)).toBeVisible();
  expect(await annotationIds(viewer)).toEqual(ids);
}

async function addAnnotations(viewer: Locator) {
  await viewer.evaluate(async (el, ids) => {
    const host = el as VellumViewerElement;
    for (const [index, id] of ids.entries()) {
      await host.getEngine().addAnnotation({
        id,
        pageIndex: 0,
        rect: { x: 0.15 + index * 0.4, y: 0.5, width: 0.24, height: 0.1 },
        color: { r: 37, g: 99, b: 235, a: 255 },
        author: null,
        createdAt: null,
        kind: { type: "rectangle", strokeWidth: 0.004, fill: null },
      });
    }
    await host.syncAnnotations();
  }, ids);
  await expectBothAnnotations(viewer);
}

async function redactSampleText(viewer: Locator) {
  await viewer.locator(".toolbar").getByRole("button", { name: "Search", exact: true }).click();
  const search = viewer.getByRole("search");
  const input = search.getByRole("textbox");
  await input.fill("다람쥐");
  await input.press("Enter");
  await expect(search.getByRole("status")).toHaveText("1 / 1");
  await search.locator('[data-action="redact-matches"]').click();
  await confirmViewerAction(viewer);
  // Applying the redaction clears the previous search after the Worker finishes.
  await expect(input).toHaveValue("");
  await input.fill("다람쥐");
  await input.press("Enter");
  await expect(search.getByRole("status")).toHaveText(ui.noResults);
  await input.press("Escape");
}

async function failNextSave(viewer: Locator) {
  await viewer.evaluate((el) => {
    const host = el as VellumViewerElement;
    const save = host.saveDocument;
    host.saveDocument = async () => {
      host.saveDocument = save;
      throw new Error("Simulated PDF save failure");
    };
  });
}

async function expectEdits(viewer: Locator, edit: "redaction" | "page deletion") {
  const first = viewer.locator('.page-slot[data-page="0"]');
  await expect(viewer.locator(".page-input + span")).toHaveText(
    edit === "redaction" ? "/ 2" : "/ 1",
  );
  await expect(first.locator("canvas")).toBeInViewport();
  await expectBothAnnotations(viewer);
  if (edit === "redaction") {
    const matches = await viewer.evaluate(async (el) => {
      const engine = (el as VellumViewerElement).getEngine();
      return (await engine.search("다람쥐")).matches.length;
    });
    expect(matches).toBe(0);
  } else {
    await expect(first.locator(".text-layer")).toContainText("2페이지");
  }
}

for (const edit of ["redaction", "page deletion"] as const) {
  test(`failed save keeps the tab active and retry preserves ${edit} and annotations (#1383)`, async ({
    page,
  }) => {
    const { ws, viewer, errors, original, blank, add, expectNotice } = await openWorkspace(page);
    const active = ws.locator('.tab-bar [role="tab"][aria-selected="true"] span');
    if (edit === "redaction") {
      await redactSampleText(viewer);
    } else {
      await viewer.locator('[data-thumb-page="0"] [data-page-action="delete"]').click();
      await confirmViewerAction(viewer);
      await expect(viewer.locator(".page-input + span")).toHaveText("/ 1");
      await expect(viewer.locator('.page-slot[data-page="0"] .text-layer')).toContainText(
        "2페이지",
      );
    }
    await addAnnotations(viewer);
    await failNextSave(viewer);
    await add.click();
    await expectNotice("save", async () => {
      await expect(active).toHaveText("Document 1");
      await expectEdits(viewer, edit);
    });

    await blank.click();
    await expect(active).toHaveText("Document 2");
    await expect(viewer.locator(".empty-state")).toBeVisible();
    await original.click();
    await expect(active).toHaveText("Document 1");
    await expectEdits(viewer, edit);
    await expect(ws.locator(".workspace-notice")).toHaveCount(0);
    expect(await errors.jsonValue()).toHaveLength(1);
    await errors.dispose();
  });
}

test("a failed split copy leaves the secondary pane blank and the primary redaction intact (#1383)", async ({
  page,
}) => {
  const { ws, viewer, errors, expectNotice } = await openWorkspace(page);
  await redactSampleText(viewer);
  await addAnnotations(viewer);
  await failNextSave(viewer);
  const split = ws.locator('button[data-action="toggle-split"]');
  const secondary = ws.locator('vellum-viewer[data-pane="secondary"]');
  const loads = await ws.evaluateHandle((el) => {
    const log: string[] = [];
    el.addEventListener("document-load", (event) => {
      const pane = event.composedPath()[0] as HTMLElement;
      if (pane.dataset.pane === "secondary") log.push("loaded");
    });
    return log;
  });
  await split.click();
  await expectNotice("save", async () => {
    await expect(split).toHaveAttribute("aria-pressed", "true");
    await expect(secondary.locator(".empty-state strong")).toBeVisible();
    await expect(secondary.locator(".page-slot")).toHaveCount(0);
    await expectEdits(viewer, "redaction");
  });
  await split.click();
  await expect(secondary).toHaveCount(0);
  await expectEdits(viewer, "redaction");
  expect(await loads.jsonValue()).toEqual([]);
  await loads.dispose();
  await errors.dispose();
});

test("a partial annotation restore warns and preserves both originals for retry (#1383)", async ({
  page,
}) => {
  const { viewer, errors, original, blank, add, expectNotice } = await openWorkspace(page);
  await addAnnotations(viewer);
  await add.click();
  await expect(viewer.locator(".empty-state")).toBeVisible();
  const attempts = await viewer.evaluateHandle((el) => {
    const engine = (el as VellumViewerElement).getEngine();
    const add = engine.addAnnotation;
    const attempted: string[] = [];
    engine.addAnnotation = async (annotation) => {
      attempted.push(annotation.id);
      if (attempted.length === 2) {
        engine.addAnnotation = add;
        throw new Error("Simulated annotation restore failure");
      }
      return add.call(engine, annotation);
    };
    return attempted;
  });
  await original.click();
  await expectNotice("restore-annotations");
  await expect(viewer).toHaveJSProperty("inert", true);
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Meta+z");
  const attempted = await attempts.jsonValue();
  expect([...attempted].sort()).toEqual(ids);
  expect(await annotationIds(viewer)).toEqual([attempted[0]]);
  await expect(viewer.locator(".annot-item[data-annot-id]")).toHaveCount(1);
  await expect(viewer.locator(`[data-annot-id="${attempted[0]}"]`)).toBeVisible();

  // Switching away from an incomplete restore must not replace the full snapshot.
  await blank.click();
  await expect(viewer.locator(".empty-state")).toBeVisible();
  await original.click();
  await expectBothAnnotations(viewer);
  await expect(viewer).toHaveJSProperty("inert", false);
  await attempts.dispose();
  await errors.dispose();
});
