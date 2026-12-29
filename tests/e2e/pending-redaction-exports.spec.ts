import { expect, test } from "@playwright/test";
import type { PendingRedactionExportKind } from "../../packages/core/src/pending-redactions.js";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { buildTextPdf } from "../../scripts/perf-bench-fixtures.mjs";
import { annotate } from "../more-menu";
import { addMarks, buttons, openViewer, outputs, pendingState } from "./pending-redaction-fixture";
import { replaceDocument } from "./replace-document";

for (const action of Object.keys(buttons) as PendingRedactionExportKind[]) {
  test(`${action} checks pending marks before exporting, honors both vetoes and proceeds once (#1153)`, async ({
    page,
  }) => {
    const {
      viewer,
      trigger,
      press,
      dialog,
      cancel,
      confirm,
      apply,
      probe,
      expectLog,
      warning,
      openWarning,
    } = await openViewer(page, action);
    const output = outputs[action];
    // A non-redaction annotation does not require a decision.
    await press();
    await expectLog(...output);
    await expect(dialog).toBeHidden();
    await addMarks(viewer);
    const pending = { marks: 2, matches: 2 };
    expect(await pendingState(viewer)).toEqual(pending);

    await probe.evaluate((state) => {
      state.cancelNext = true;
    });
    await press();
    await expectLog(warning(true));
    await expect(dialog).toBeHidden();
    expect(await pendingState(viewer)).toEqual(pending);

    await openWarning();
    await cancel.click();
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
    expect(await pendingState(viewer)).toEqual(pending);
    await expectLog();

    await openWarning();
    await confirm.click();
    await expect(dialog).toBeHidden();
    await expectLog(...output);
    expect(await pendingState(viewer)).toEqual(pending);

    await openWarning();
    await apply.click();
    await expect(dialog).toBeHidden();
    await expectLog("apply:2", "applied", ...output);
    expect(await pendingState(viewer)).toEqual({ marks: 0, matches: 0 });
    await expect(viewer.locator(".annot-redact")).toHaveCount(0);
    if (action === "save") {
      const saved = await probe.evaluate((state) => state.lastPdf);
      await replaceDocument(viewer, {
        name: "applied.pdf",
        mimeType: "application/pdf",
        buffer: Buffer.from(saved),
      });
      expect(await pendingState(viewer)).toEqual({ marks: 0, matches: 0 });
    }
    await expectLog();
    await probe.dispose();
  });
}

test("replacing a document discards its pending export and any late approval (#1153)", async ({
  page,
}) => {
  const { viewer, trigger, dialog, confirm, probe, expectLog, openWarning } = await openViewer(
    page,
    "save",
  );
  await addMarks(viewer);
  await openWarning();
  const previous = await confirm.evaluateHandle((button) => button as HTMLButtonElement);
  // The modal makes the file picker inert. A host application can still
  // replace the document through the public API while approval is pending.
  await viewer.evaluate(
    async (el, bytes) => {
      const file = new File([new Uint8Array(bytes)], "next.pdf", { type: "application/pdf" });
      await (el as VellumViewerElement).loadDocument(file);
    },
    Array.from(buildTextPdf(1)),
  );
  await expect(viewer.locator(".page-input + span")).toHaveText("/ 1");
  await expect(dialog).toBeHidden();
  await previous.evaluate((button) => button.click());
  await previous.dispose();
  expect(await pendingState(viewer)).toEqual({ marks: 0, matches: 1 });
  await expectLog();
  await trigger.click();
  await expectLog(...outputs.save);
  await expect(dialog).toBeHidden();
  await probe.dispose();
});

test("read-only exports warn without offering an edit and stale approvals do not save (#1153)", async ({
  page,
}) => {
  const { viewer, trigger, dialog, apply, confirm, expectLog, warning, probe } = await openViewer(
    page,
    "save",
  );
  await addMarks(viewer);
  await viewer.evaluate(async (el) => {
    const host = el as VellumViewerElement;
    host.readOnly = true;
    host.locale = "ko";
    await host.updateComplete;
  });
  await trigger.click();
  await expectLog(warning(false));
  await expect(dialog).toContainText("적용하지 않은 영구 삭제 표시 2건");
  await expect(dialog).toContainText("원문이 PDF에 남아 있습니다");
  await expect(apply).toHaveCount(0);
  await viewer.evaluate((el) => (el as VellumViewerElement).getEngine().removeAnnotation("mask-1"));
  await confirm.click();
  await expect(dialog).toBeHidden();
  expect(await pendingState(viewer)).toEqual({ marks: 1, matches: 2 });
  await trigger.click();
  await expect(dialog).toContainText("적용하지 않은 영구 삭제 표시 1건");
  await confirm.click();
  await expectLog({ ...warning(false), detail: { action: "save", count: 1 } }, ...outputs.save);
  await probe.dispose();
});

test("the encrypted save control also asks before saving with pending marks (#1153)", async ({
  page,
}) => {
  const { viewer, dialog, cancel, confirm, expectLog, warning, probe } = await openViewer(
    page,
    "save",
  );
  await addMarks(viewer);
  await viewer.locator('[data-action="toggle-tools-hub"]').click();
  await viewer.locator('[data-tool-tab="security"]').click();
  const card = viewer.locator("vellum-encryption-dialog");
  const submit = card.locator('button[type="submit"]');
  await expect(submit).toBeVisible();
  await card.evaluate((el) => {
    el.dispatchEvent(
      new CustomEvent("vellum-encrypt-save", {
        detail: {},
        bubbles: true,
        composed: true,
      }),
    );
  });
  await expectLog("viewer-error");
  await expect(dialog).toBeHidden();
  expect(await pendingState(viewer)).toEqual({ marks: 2, matches: 2 });
  const submitSynthetic = async () => {
    await expect(submit).toBeVisible();
    await card.evaluate((el) => {
      const value = crypto.randomUUID();
      for (const name of ["userPassword", "confirmUserPassword", "ownerPassword"]) {
        const field = el.shadowRoot?.querySelector<HTMLInputElement>(`input[name="${name}"]`);
        if (!field) throw new Error("Missing input");
        field.value = name === "ownerPassword" ? crypto.randomUUID() : value;
        field.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    await submit.click();
    await expect(dialog).toBeVisible();
    await expectLog(warning(false));
  };
  await submitSynthetic();
  await cancel.click();
  await expect(submit).toBeFocused();
  await submitSynthetic();
  await confirm.click();
  await expectLog("save", "pdf-ready");
  await probe.dispose();
});

test("moving a mark during final synchronization cancels the destructive export (#1153)", async ({
  page,
}) => {
  const { viewer, apply, dialog, expectLog, openWarning, probe } = await openViewer(page, "save");
  await addMarks(viewer);
  await openWarning();
  await viewer.evaluate((el) => {
    const engine = (el as VellumViewerElement).getEngine();
    const list = engine.listAnnotations;
    engine.listAnnotations = async () => {
      engine.listAnnotations = list;
      const original = await list.call(engine);
      const mark = original.find((a) => a.id === "mask-1");
      if (!mark) throw new Error("Missing mark");
      await engine.updateAnnotation({ ...mark, rect: { ...mark.rect, y: 0.5 } });
      return original;
    };
  });
  await apply.click();
  await expect(dialog).toBeHidden();
  await expectLog("viewer-error");
  expect(await pendingState(viewer)).toEqual({ marks: 2, matches: 2 });
  await probe.dispose();
});

test("moving a mark after the worker applies redactions preserves the new position and stops export (#1153)", async ({
  page,
}) => {
  const { viewer, apply, dialog, expectLog, openWarning, probe } = await openViewer(page, "save");
  await addMarks(viewer);
  await openWarning();
  await viewer.evaluate(async (el) => {
    const engine = (el as VellumViewerElement).getEngine();
    const mark = (await engine.listAnnotations()).find((item) => item.id === "mask-1");
    if (!mark) throw new Error("Missing mark");
    const apply = engine.applyRedactions;
    engine.applyRedactions = async (regions) => {
      engine.applyRedactions = apply;
      const result = await apply.call(engine, regions);
      await engine.updateAnnotation({ ...mark, rect: { ...mark.rect, y: 0.5 } });
      return result;
    };
  });
  await apply.click();
  await expect(dialog).toBeHidden();
  await expectLog("apply:2", "applied", "viewer-error");
  const moved = await viewer.evaluate(async (el) => {
    const annotations = await (el as VellumViewerElement).getEngine().listAnnotations();
    return annotations.find((item) => item.id === "mask-1");
  });
  expect(moved).toMatchObject({ rect: { y: 0.5 }, kind: { type: "redact", applied: false } });
  await expectLog();
  await probe.dispose();
});

test("a mark added while returning the final empty list blocks the export (#1153)", async ({
  page,
}) => {
  const { viewer, apply, dialog, expectLog, openWarning, probe } = await openViewer(page, "save");
  await addMarks(viewer);
  await openWarning();
  await viewer.evaluate(async (el) => {
    const host = el as VellumViewerElement;
    const engine = host.getEngine();
    const mark = (await engine.listAnnotations()).find((item) => item.id === "mask-0");
    if (!mark) throw new Error("Missing mark");
    const apply = host.applyRedactions;
    host.applyRedactions = async () => {
      host.applyRedactions = apply;
      const result = await apply.call(host);
      // The controller has finished removing marks and synchronizing. Only intercept
      // the exporter's verification read, without relying on an internal call count.
      const list = engine.listAnnotations;
      engine.listAnnotations = async () => {
        engine.listAnnotations = list;
        const original = await list.call(engine);
        await engine.addAnnotation({ ...mark, id: "late-mark", rect: { ...mark.rect, y: 0.65 } });
        return original;
      };
      return result;
    };
  });
  await apply.click();
  await expect(dialog).toBeHidden();
  await expectLog("apply:2", "applied", "viewer-error");
  const marks = await viewer.evaluate(async (el) => {
    const annotations = await (el as VellumViewerElement).getEngine().listAnnotations();
    return annotations.filter((item) => item.kind.type === "redact").map((item) => item.id);
  });
  expect(marks).toEqual(["late-mark"]);
  await expectLog();
  await probe.dispose();
});

test("enabling modification restrictions during the first sync leaves all original text intact (#1153)", async ({
  page,
}) => {
  const { viewer, apply, dialog, expectLog, openWarning, probe } = await openViewer(page, "save");
  await addMarks(viewer);
  await viewer.evaluate((el) => {
    const host = el as VellumViewerElement;
    const doc = host.getEngine().getState().document;
    if (!doc) throw new Error("Missing document");
    doc.permissions = { annotate: true, modify: false };
    host.requestUpdate();
  });
  await expect(viewer).toHaveJSProperty("respectPermissions", false);
  await openWarning();
  await viewer.evaluate((el) => {
    const host = el as VellumViewerElement;
    const engine = host.getEngine();
    const list = engine.listAnnotations;
    engine.listAnnotations = async () => {
      engine.listAnnotations = list;
      const original = await list.call(engine);
      host.respectPermissions = true;
      await host.updateComplete;
      return original;
    };
  });
  await apply.click();
  await expect(dialog).toBeHidden();
  await expectLog("viewer-error");
  await expect(viewer).toHaveJSProperty("respectPermissions", true);
  await annotate(viewer);
  await expect(viewer.locator('[data-tool="rectangle"]')).toBeEnabled();
  await expect(viewer.locator('[data-action="apply-redactions"]')).toBeDisabled();
  expect(await pendingState(viewer)).toEqual({ marks: 2, matches: 2 });
  await expectLog();
  await probe.dispose();
});
