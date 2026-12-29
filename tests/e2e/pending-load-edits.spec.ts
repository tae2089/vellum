import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { annotate, openMore } from "../more-menu";
import { confirmViewerAction } from "./confirm-viewer-action";
import { addMarks } from "./pending-redaction-fixture";
import { replaceDocument } from "./replace-document";

const korean = path.resolve("tests/fixtures/korean-sample.pdf");
const form = path.resolve("tests/fixtures/acroform-sample.pdf");
const applicant = 'input[data-field-name="applicant_name"]';
const agreement = 'input[data-field-name="agree_terms"]';
const title = "Vellum 한글 PDF 렌더링 테스트";

// Pause only this File. The active PDF, both adapters, and all Worker replies remain real.
async function pauseRead(viewer: Locator, operation: "replace" | "merge") {
  const pathToPdf = operation === "replace" ? form : korean;
  return viewer.evaluateHandle(
    async (el, { operation, name, base64 }) => {
      const host = el as VellumViewerElement;
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const file = new File([bytes], name, { type: "application/pdf" });
      const read = file.arrayBuffer.bind(file);
      let release!: (succeed: boolean) => void;
      const held = new Promise<boolean>((resolve) => {
        release = resolve;
      });
      let started!: () => void;
      const reading = new Promise<void>((resolve) => {
        started = resolve;
      });
      file.arrayBuffer = async () => {
        started();
        if (!(await held)) throw new Error("Test file read failed");
        return read();
      };
      const task =
        operation === "replace" ? host.loadDocument(file) : host.getEngine().mergeDocument(file);
      const result = task.then(
        () => null,
        (error) => ({ name: error.name, code: error.code }),
      );
      await Promise.race([
        reading,
        result.then(() => {
          throw new Error("The operation finished before reading the file");
        }),
      ]);
      await host.updateComplete;
      return async (succeed: boolean) => {
        release(succeed);
        const error = await result;
        await host.updateComplete;
        return error;
      };
    },
    {
      operation,
      name: path.basename(pathToPdf),
      base64: readFileSync(pathToPdf).toString("base64"),
    },
  );
}

async function expectControls(viewer: Locator, locked: boolean) {
  const controls = [
    ...["merge-pdf", "undo", "redo", "apply-redactions"].map(
      (action) => `button[data-action="${action}"]`,
    ),
    ...["note", "rectangle", "redact"].map((tool) => `button[data-tool="${tool}"]`),
    ...["rotate", "move-down", "delete"].map(
      (action) => `[data-thumb-page="0"] button[data-page-action="${action}"]`,
    ),
  ];
  await annotate(viewer);
  // These are in the closed More menu, so only their state can be read.
  for (const action of ["flatten-pdf", "import-xfdf", "add-watermark"]) {
    const item = viewer.locator(`button[data-action="${action}"]`);
    if (locked) await expect(item).toBeDisabled();
    else await expect(item).toBeEnabled();
  }
  for (const selector of controls) {
    const button = viewer.locator(selector);
    await expect(button).toBeVisible();
    if (locked) await expect(button).toBeDisabled();
    else await expect(button).toBeEnabled();
  }
}

async function annotationIds(viewer: Locator) {
  return viewer.evaluate(async (el) => {
    const engine = (el as VellumViewerElement).getEngine();
    await engine.getPendingEdits();
    return (await engine.listAnnotations()).map((a) => a.id).sort();
  });
}

async function openMarkedPdf(page: Page) {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await replaceDocument(viewer, korean);
  await expect(viewer.locator(".text-layer").first()).toContainText(title);
  await addMarks(viewer);
  // Leave one pending mark and one redo entry, so every control starts enabled.
  await annotate(viewer);
  await viewer.locator('[data-action="undo"]').click();
  await expectControls(viewer, false);
  expect(await annotationIds(viewer)).toEqual(["mask-0"]);
  return viewer;
}

async function replaceWhileEditing(viewer: Locator, succeed: boolean) {
  const pending = await pauseRead(viewer, "replace");
  try {
    await expect(viewer.locator(".viewport .empty-state")).toBeVisible();
    await expectControls(viewer, true);
    for (const key of ["Control+z", "Control+y"]) {
      await viewer.locator(".viewport").press(key);
      expect(await annotationIds(viewer)).toEqual(["mask-0"]);
    }
    const error = await pending.evaluate((finish, ok) => finish(ok), succeed);
    expect(error).toBeNull();
  } finally {
    await pending.dispose();
  }
}

async function formValues(viewer: Locator) {
  return viewer.evaluate(async (el) => {
    const engine = (el as VellumViewerElement).getEngine();
    await engine.getPendingEdits();
    const fields = await engine.getFormFields(0);
    return {
      name: fields.find((field) => field.name === "applicant_name")?.value,
      agreed: fields.find((field) => field.name === "agree_terms")?.checked,
    };
  });
}

async function expectPristineForm(viewer: Locator) {
  await expect(viewer.getByTestId("load-error-banner")).toHaveCount(0);
  await expect(viewer.locator(applicant)).toBeVisible();
  await expect(viewer.locator(applicant)).toHaveValue("");
  await expect(viewer.locator(agreement)).not.toBeChecked();
  expect(await formValues(viewer)).toEqual({ name: "", agreed: false });
  expect(await annotationIds(viewer)).toEqual([]);
  await expect(viewer.locator("[data-annot-id], .annot-redact")).toHaveCount(0);
  await expect(viewer.locator('[data-action="apply-redactions"]')).toHaveCount(0);
  const state = await viewer.evaluate(async (el) => {
    const engine = (el as VellumViewerElement).getEngine();
    const doc = engine.getState().document;
    return {
      pages: doc?.pageCount,
      rotation: doc?.pages[0].rotation,
      dirty: engine.isDocumentDirty(),
      history: await engine.getHistoryState(),
    };
  });
  expect(state).toEqual({
    pages: 1,
    rotation: 0,
    dirty: false,
    history: { canUndo: false, canRedo: false },
  });
}

test("a failed replacement unlocks the original PDF with its edits and history intact (#1714)", async ({
  page,
}) => {
  const viewer = await openMarkedPdf(page);
  await replaceWhileEditing(viewer, false);
  await expect(viewer.getByTestId("load-error-banner")).toContainText("acroform-sample.pdf");
  await expect(viewer.locator(".text-layer").first()).toContainText(title);
  await expect(viewer.locator(".annot-redact")).toHaveCount(1);
  await expectControls(viewer, false);
  await annotate(viewer);
  await viewer.locator('[data-action="redo"]').click();
  await expect.poll(() => annotationIds(viewer)).toEqual(["mask-0", "mask-1"]);
  await viewer.locator('[data-thumb-page="1"] [data-page-action="delete"]').click();
  await confirmViewerAction(viewer);
  await expect(viewer.locator("[data-thumb-page]")).toHaveCount(1);
  await expect(viewer.locator(".text-layer").first()).toContainText(title);
});

test("a successful replacement keeps the incoming PDF pristine and editable (#1714)", async ({
  page,
}) => {
  const viewer = await openMarkedPdf(page);
  await replaceWhileEditing(viewer, true);
  await expectPristineForm(viewer);
  await annotate(viewer);
  await expect(viewer.locator('[data-tool="redact"]')).toBeEnabled();
  await expect(viewer.locator('[data-page-action="rotate"]')).toBeEnabled();
  await viewer.locator(applicant).fill("Vellum");
  await viewer.locator(agreement).check();
  await expect.poll(() => formValues(viewer)).toEqual({ name: "Vellum", agreed: true });
});

test("an SDK merge started during replacement cannot append pages to the new PDF (#1714)", async ({
  page,
}) => {
  const viewer = await openMarkedPdf(page);
  const replacement = await pauseRead(viewer, "replace");
  const merge = await pauseRead(viewer, "merge");
  try {
    expect(await replacement.evaluate((finish) => finish(true))).toBeNull();
    expect(await merge.evaluate((finish) => finish(true))).toEqual({
      name: "VellumError",
      code: "PAGE_OPERATION_FAILED",
    });
    await expectPristineForm(viewer);
  } finally {
    await merge.dispose();
    await replacement.dispose();
  }
});

for (const action of ["merge-pdf", "import-xfdf"]) {
  test(`a late ${action} file selection cannot edit the replacement PDF (#1714)`, async ({
    page,
  }) => {
    const viewer = await openMarkedPdf(page);
    const selection =
      action === "merge-pdf"
        ? korean
        : {
            name: "original.xfdf",
            mimeType: "application/xml",
            buffer: Buffer.from(
              await viewer.evaluate((el) => (el as VellumViewerElement).exportXfdf()),
            ),
          };
    const opening = page.waitForEvent("filechooser");
    if (action === "import-xfdf") await openMore(viewer);
    await viewer.locator(`button[data-action="${action}"]`).click();
    const chooser = await opening;
    // A host can replace the document while the native file chooser is still open.
    await replaceDocument(viewer, form);
    await expectPristineForm(viewer);
    const errors = await viewer.evaluateHandle((el) => {
      const codes: string[] = [];
      el.addEventListener("viewer-error", (event) =>
        codes.push((event as CustomEvent).detail.code),
      );
      return codes;
    });
    try {
      await chooser.setFiles(selection);
      await expect.poll(() => errors.jsonValue()).toEqual(["PAGE_OPERATION_FAILED"]);
      await expectPristineForm(viewer);
      expect(await errors.jsonValue()).toEqual(["PAGE_OPERATION_FAILED"]);
    } finally {
      await errors.dispose();
    }
  });
}
