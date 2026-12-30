import { expect, type Page, test } from "@playwright/test";
import type { FormBuilderController } from "../../packages/core/src/form-builder.js";
import { getMessages } from "../../packages/core/src/i18n.js";
import type { VellumFormBuilderElement } from "../../packages/ui/src/components/form-builder.js";
import { loadDemoComponents } from "./load-demo-components";

async function mountBuilder(page: Page, locale: "ko" | "en" = "en") {
  await page.goto("/");
  await loadDemoComponents(page, "vellum-form-builder");
  await page.evaluate((language) => {
    const el = document.createElement("vellum-form-builder") as VellumFormBuilderElement;
    el.locale = language;
    el.style.cssText = "width:min(460px, 95vw);margin:24px auto;";
    document.body.replaceChildren(el);
  }, locale);
  const builder = page.locator("vellum-form-builder");
  const dialog = builder.locator('dialog[data-action="confirm-dialog"]');
  return { builder, dialog };
}

for (const locale of ["ko", "en"] as const) {
  test(`#1240 delete confirm shows page/type only, focuses Cancel, handles Escape/repeat/target change (${locale})`, async ({
    page,
  }) => {
    const { builder, dialog } = await mountBuilder(page, locale);
    const ui = getMessages(locale).ui;
    const typeLabel = ui.formFieldTypeText;

    // Seed same-type ("text") fields on page 1 and page 2 with synthetic sensitive-looking values.
    await builder.evaluate((el) => {
      const host = el as VellumFormBuilderElement;
      host.controller.addField({
        id: "field-1",
        pageIndex: 0,
        type: "text",
        name: "SYNTH_NAME_P1",
        defaultValue: "SYNTH_VALUE_P1",
        rect: { left: 0.1, top: 0.1, width: 0.3, height: 0.05 },
      });
      host.controller.addField({
        id: "field-2",
        pageIndex: 1,
        type: "text",
        name: "SYNTH_NAME_P2",
        defaultValue: "SYNTH_VALUE_P2",
        rect: { left: 0.1, top: 0.1, width: 0.3, height: 0.05 },
      });
      host.selectedId = "field-2";
    });

    const deleteBtn = builder.locator('button[data-action="delete-field"]');
    await deleteBtn.click();
    await expect(dialog).toHaveAccessibleName(ui.deleteFieldConfirmTitle);
    const expectedP2 = ui.deleteFieldConfirmMessage
      .replace("{page}", "2")
      .replace("{type}", typeLabel);
    await expect(dialog.locator("#confirm-message")).toHaveText(expectedP2);
    await expect(dialog).not.toContainText(/SYNTH_NAME|SYNTH_VALUE/);
    const cancelBtn = dialog.locator('[data-action="cancel"]');
    await expect(cancelBtn).toBeFocused();

    // Cancel preserves draft and returns focus to delete trigger.
    await cancelBtn.click();
    await expect(dialog).toHaveCount(0);
    await expect(deleteBtn).toBeFocused();
    await expect(builder.locator(".list-item")).toHaveCount(2);

    // Escape preserves draft.
    await deleteBtn.click();
    await expect(dialog).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(builder.locator(".list-item")).toHaveCount(2);

    // Changing selected target while confirmation is open invalidates the pending delete.
    await deleteBtn.click();
    const oldConfirm = await dialog.locator('[data-action="confirm"]').elementHandle();
    await builder.evaluate((el) => {
      (el as VellumFormBuilderElement).selectedId = "field-1";
    });
    await expect(dialog).toHaveCount(0);
    await oldConfirm?.evaluate((btn) => (btn as HTMLButtonElement).click());
    await expect(builder.locator(".list-item")).toHaveCount(2);

    // Now confirm deletion on page 1's text field; repeated clicks delete only once.
    await deleteBtn.click();
    const expectedP1 = ui.deleteFieldConfirmMessage
      .replace("{page}", "1")
      .replace("{type}", typeLabel);
    await expect(dialog.locator("#confirm-message")).toHaveText(expectedP1);
    const confirmBtn = dialog.locator('[data-action="confirm"]');
    await confirmBtn.evaluate((btn) => {
      const el = btn as HTMLButtonElement;
      el.click();
      el.click();
    });
    await expect(dialog).toHaveCount(0);
    await expect(builder.locator(".list-item")).toHaveCount(1);
    await expect(builder.locator('.list-item[data-field-id="field-2"]')).toHaveCount(1);
  });
}

test("#1241 JSON import preview validates, shows counts only, handles stale review/cancel/apply", async ({
  page,
}) => {
  const { builder, dialog } = await mountBuilder(page, "en");
  const ui = getMessages("en").ui;
  await builder.evaluate((el) => {
    const host = el as VellumFormBuilderElement;
    host.controller.addField({
      id: "f1",
      pageIndex: 0,
      type: "text",
      name: "ORIG_FIELD_NAME",
      defaultValue: "ORIG_VALUE",
      rect: { left: 0.1, top: 0.1, width: 0.3, height: 0.05 },
    });
  });

  // Invalid JSON keeps existing draft and exposes code only (no raw JSON/values).
  const badRes = await builder.evaluate(async (el) => {
    const host = el as VellumFormBuilderElement;
    return host.requestImportJson('[{"name":"LEAKED_RAW"');
  });
  expect(badRes.applied).toBe(false);
  expect(badRes.reason).toBe("validation_failed");
  const notice = builder.locator('[data-notice="import-status"]');
  await expect(notice).toContainText("invalid_json");
  await expect(notice).not.toContainText("LEAKED_RAW");

  // Valid partial change: Cancel keeps draft.
  const incomingJson = JSON.stringify([
    {
      id: "f1",
      pageIndex: 0,
      type: "text",
      name: "UPDATED_NAME_SYNTH",
      defaultValue: "UPDATED_VALUE_SYNTH",
      rect: { left: 0.1, top: 0.1, width: 0.3, height: 0.05 },
    },
    {
      id: "f2",
      pageIndex: 0,
      type: "checkbox",
      name: "ADDED_CHECKBOX_SYNTH",
      rect: { left: 0.1, top: 0.18, width: 0.3, height: 0.05 },
    },
  ]);
  const cancelPromise = builder.evaluate(
    (el, json) => (el as VellumFormBuilderElement).requestImportJson(json),
    incomingJson,
  );
  await expect(dialog).toHaveAccessibleName(ui.importFormConfirmTitle);
  await expect(dialog.locator("#confirm-message")).toHaveText(
    ui.importFormConfirmMessage
      .replace("{added}", "1")
      .replace("{changed}", "1")
      .replace("{removed}", "0")
      .replace("{total}", "2"),
  );
  await expect(dialog).not.toContainText(/SYNTH|ORIG_FIELD|ORIG_VALUE/);
  await expect(dialog.locator('[data-action="cancel"]')).toBeFocused();
  await dialog.locator('[data-action="cancel"]').click();
  expect((await cancelPromise).reason).toBe("cancelled");
  await expect(builder.locator(".list-item")).toHaveCount(1);

  // Mid-review edit invalidates preview and refuses apply.
  const stalePromise = builder.evaluate(
    (el, json) => (el as VellumFormBuilderElement).requestImportJson(json),
    incomingJson,
  );
  await expect(dialog).toHaveCount(1);
  await builder.evaluate((el) => {
    (el as VellumFormBuilderElement).controller.updateField("f1", { defaultValue: "CONCURRENT" });
  });
  await expect(dialog).toHaveCount(0);
  expect((await stalePromise).reason).toBe("stale_preview");
  await expect(notice).toHaveText(ui.importFormStaleNotice);

  // Fresh import review & approve applies atomically.
  const applyPromise = builder.evaluate(
    (el, json) => (el as VellumFormBuilderElement).requestImportJson(json),
    incomingJson,
  );
  await expect(dialog).toHaveCount(1);
  await dialog.locator('[data-action="confirm"]').click();
  const applied = await applyPromise;
  expect(applied.applied).toBe(true);
  await expect(builder.locator(".list-item")).toHaveCount(2);
});

test("#4152 local edits to a field snapshot preserve the import review counts", async ({
  page,
}) => {
  const { builder, dialog } = await mountBuilder(page, "en");
  await builder.locator('button[data-add-field="select"]').click();
  const originalJson = await builder.evaluate((el) => {
    const { controller, selectedId } = el as VellumFormBuilderElement;
    const json = controller.toJson();
    const field = controller.getField(selectedId ?? "");
    if (!field) throw new Error("Expected a selected field");
    field.rect.left = 0.5;
    field.options?.push("Local option");
    return json;
  });

  const pending = builder.evaluate(
    (el, json) => (el as VellumFormBuilderElement).requestImportJson(json),
    originalJson,
  );
  await expect(dialog.locator("#confirm-message")).toContainText("changed 0, removed 0");
  await dialog.locator('[data-action="cancel"]').click();
  expect((await pending).applied).toBe(false);
});

test("#1356 keyboard enters field list via Tab, selects field with ArrowUp, edits name", async ({
  page,
}) => {
  const { builder } = await mountBuilder(page, "en");
  await builder.locator('button[data-add-field="text"]').click();
  await builder.locator('button[data-add-field="text"]').click();
  await expect(builder.locator('.list-item[data-field-id="field-2"]')).toHaveAttribute(
    "aria-selected",
    "true",
  );

  // Focus last palette button (+ signature), press Tab -> enters field list at selected item.
  await builder.locator('button[data-add-field="signature"]').focus();
  await page.keyboard.press("Tab");
  await expect(builder.locator('.list-item[data-field-id="field-2"]')).toBeFocused();

  // ArrowUp selects field-1 identically to mouse click.
  await page.keyboard.press("ArrowUp");
  await expect(builder.locator('.list-item[data-field-id="field-1"]')).toBeFocused();
  await expect(builder.locator('.list-item[data-field-id="field-1"]')).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(builder.locator('[data-editing-field="field-1"]')).toHaveCount(1);

  // Tab jumps directly into Field Name editor and edits field-1.
  await page.keyboard.press("Tab");
  const nameInput = builder.locator('input[data-field-prop="name"]');
  await expect(nameInput).toBeFocused();
  await nameInput.fill("keyboard_edited");
  await expect(builder.locator('.list-item[data-field-id="field-1"]')).toContainText(
    "keyboard_edited",
  );
});

test("#4153 import review counts match the applied field bounds", async ({ page }) => {
  const { builder, dialog } = await mountBuilder(page, "en");
  await builder.evaluate((el) => {
    (el as VellumFormBuilderElement).controller.addField({
      id: "field",
      pageIndex: 0,
      type: "text",
      name: "Field",
      rect: { left: 0.2, top: 0.2, width: 0.01, height: 0.05 },
    });
  });

  for (const [width, appliedWidth, changed] of [
    [0.004, 0.01, 0],
    [0.1, 0.1, 1],
  ] as const) {
    const pending = builder.evaluate((el, width) => {
      const host = el as VellumFormBuilderElement;
      const field = host.controller.getField("field");
      if (!field) throw new Error("Expected a field to import");
      field.rect.width = width;
      return host.requestImportJson(JSON.stringify([field]));
    }, width);
    await expect(dialog.locator("#confirm-message")).toContainText(`changed ${changed}, removed 0`);
    await dialog.locator('[data-action="confirm"]').click();
    const result = await pending;
    expect(result.applied).toBe(true);
    expect(result.drafts[0]?.rect.width).toBe(appliedWidth);
  }
});

test("#1369 backspacing Option 2 preserves comma/space and typing Cherry produces two options", async ({
  page,
}) => {
  const { builder } = await mountBuilder(page, "en");
  await builder.locator('button[data-add-field="select"]').click();
  const optionsInput = builder.locator('input[data-field-prop="options"]');
  await optionsInput.focus();
  await optionsInput.evaluate((input: HTMLInputElement) => {
    input.setSelectionRange(input.value.length, input.value.length);
  });
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press("Backspace");
  }
  await expect(optionsInput).toHaveValue("Option 1, ");
  await page.keyboard.type("Cherry");
  await expect(optionsInput).toHaveValue("Option 1, Cherry");
  await optionsInput.press("Enter");
  const stored = await builder.evaluate((el) => {
    const host = el as VellumFormBuilderElement;
    return host.controller.getField(host.selectedId ?? "")?.options;
  });
  expect(stored).toEqual(["Option 1", "Cherry"]);
});

test("#4147 custom placement dimensions survive in the field editor", async ({ page }) => {
  const { builder } = await mountBuilder(page, "en");
  await builder.evaluate((el) => {
    const host = el as VellumFormBuilderElement;
    const Controller = host.controller.constructor as typeof FormBuilderController;
    const rect = Controller.findNextAvailableRect(host.controller.listFields(0), {
      width: 0.125,
      height: 0.0375,
    });
    if (!rect) throw new Error("Expected a placement for the requested field");
    host.controller.addField({ id: "custom", pageIndex: 0, type: "text", name: "Custom", rect });
    host.selectedId = "custom";
  });
  await expect(builder.getByRole("spinbutton", { name: "W" })).toHaveValue("0.125");
  await expect(builder.getByRole("spinbutton", { name: "H" })).toHaveValue("0.0375");
});

test("#4148 adds a field in a free gap between grid slots", async ({ page }) => {
  const { builder } = await mountBuilder(page, "en");
  await builder.evaluate((el) => {
    const host = el as VellumFormBuilderElement;
    host.controller.addField({
      id: "left",
      pageIndex: 0,
      type: "text",
      name: "Left column",
      rect: { left: 0, top: 0, width: 0.235, height: 1 },
    });
    host.controller.addField({
      id: "right",
      pageIndex: 0,
      type: "text",
      name: "Right column",
      rect: { left: 0.545, top: 0, width: 0.455, height: 1 },
    });
  });
  await builder.locator('button[data-add-field="text"]').click();
  await expect(builder.locator(".list-item")).toHaveCount(3);
  await expect(builder.getByRole("spinbutton", { name: "X" })).toHaveValue("0.235");
  await expect(builder.getByRole("spinbutton", { name: "Y" })).toHaveValue("0");
  await expect(builder.getByRole("spinbutton", { name: "W" })).toHaveValue("0.3");
});

test("#1526 deleting middle field and adding reuses open slot without overlapping", async ({
  page,
}) => {
  const { builder, dialog } = await mountBuilder(page, "en");
  const addText = builder.locator('button[data-add-field="text"]');
  await addText.click();
  await addText.click();
  await addText.click();

  // Select text_2 (middle) and delete it via confirmation modal.
  await builder.locator('.list-item[data-field-id="field-2"]').click();
  await builder.locator('button[data-action="delete-field"]').click();
  await dialog.locator('[data-action="confirm"]').click();
  await expect(builder.locator(".list-item")).toHaveCount(2);

  // Add text_4 and verify it does NOT overlap text_3.
  await addText.click();
  const rects = await builder.evaluate((el) => {
    const host = el as VellumFormBuilderElement;
    return {
      f3: host.controller.getField("field-3")?.rect,
      f4: host.controller.getField("field-4")?.rect,
    };
  });
  expect(rects.f3).toEqual({ left: 0.1, top: 0.26, width: 0.3, height: 0.05 });
  expect(rects.f4).toEqual({ left: 0.1, top: 0.18, width: 0.3, height: 0.05 });
});
