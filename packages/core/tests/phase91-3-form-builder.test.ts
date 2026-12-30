import { describe, expect, it, vi } from "vitest";
import {
  FormBuilderController,
  findNextAvailableFieldRect,
  rectsOverlap,
} from "../src/form-builder.js";
import { enMessages } from "../src/i18n-en.js";
import { formBuilderEnUi, formBuilderKoUi } from "../src/i18n-form-builder.js";
import { koMessages } from "../src/i18n-ko.js";

function seedController(): FormBuilderController {
  const controller = new FormBuilderController();
  controller.addField({
    id: "field-1",
    pageIndex: 0,
    type: "text",
    name: "SECRET_NAME_ALPHA",
    defaultValue: "SECRET_VALUE_ALPHA",
    rect: { left: 0.1, top: 0.1, width: 0.3, height: 0.05 },
  });
  controller.addField({
    id: "field-2",
    pageIndex: 1,
    type: "select",
    name: "PLAN_TIER",
    defaultValue: "ENTERPRISE",
    options: ["Basic", "Pro", "Enterprise"],
    rect: { left: 0.1, top: 0.2, width: 0.3, height: 0.05 },
  });
  return controller;
}

describe("Phase 91-3 core: form builder import preview (#1241), layout (#1526), i18n", () => {
  it.each(["addField", "updateField", "getField", "moveField", "resizeField"] as const)(
    "#4152 %s returns a detached field snapshot",
    (method) => {
      const controller = seedController();
      const original = controller.listFields(1)[0];
      if (!original) throw new Error("Expected a seeded select field");
      const listener = vi.fn();
      controller.subscribe(listener);
      const revisionBefore = controller.getRevision();
      const snapshots = {
        addField: () => controller.addField(original),
        updateField: () => controller.updateField(original.id, { name: "Subscription" }),
        getField: () => controller.getField(original.id),
        moveField: () => controller.moveField(original.id, 0.2, 0.3),
        resizeField: () => controller.resizeField(original.id, 0.2, 0.03),
      };
      const snapshot = snapshots[method]();
      if (!snapshot) throw new Error("Expected a returned field");
      const revision = controller.getRevision();
      expect(revision).toBe(revisionBefore + (method === "getField" ? 0 : 1));
      expect(listener).toHaveBeenCalledTimes(revision - revisionBefore);
      listener.mockClear();

      const json = controller.toJson();
      const preview = controller.previewImportJson(json);
      expect(preview.counts).toMatchObject({ changed: 0, unchanged: 2 });
      snapshot.name = "Local edit";
      snapshot.rect.left = 0.5;
      snapshot.options?.push("Custom");

      expect(controller.getRevision()).toBe(revision);
      expect(listener).not.toHaveBeenCalled();
      expect(controller.toJson()).toBe(json);
      expect(controller.previewImportJson(json).counts).toEqual(preview.counts);
      expect(controller.applyImportPreview(preview).applied).toBe(true);
      expect(controller.listFields()).toEqual(JSON.parse(json));
      expect(controller.getRevision()).toBe(revision + 1);
    },
  );

  it("#1241 previews diff counts without mutating drafts or leaking field values/raw JSON", () => {
    const controller = seedController();
    const listener = vi.fn();
    controller.subscribe(listener);
    const revBefore = controller.getRevision();

    const incoming = [
      {
        id: "field-1",
        pageIndex: 0,
        type: "text",
        name: "SECRET_NAME_ALPHA",
        defaultValue: "SECRET_VALUE_ALPHA",
        rect: { left: 0.1, top: 0.1, width: 0.3, height: 0.05 },
      },
      {
        id: "field-3",
        pageIndex: 0,
        type: "checkbox",
        name: "NEW_PRIVATE_FIELD",
        defaultValue: "PRIVATE_DEFAULT_999",
        rect: { left: 0.1, top: 0.3, width: 0.3, height: 0.05 },
      },
    ];
    const preview = controller.previewImportJson(JSON.stringify(incoming), 2);
    expect(preview.ok).toBe(true);
    expect(preview.counts).toEqual({
      added: 1,
      changed: 0,
      removed: 1,
      unchanged: 1,
      totalIncoming: 2,
    });
    expect(preview.issues).toEqual([]);
    const serialized = JSON.stringify(preview);
    expect(serialized).not.toContain("SECRET_NAME_ALPHA");
    expect(serialized).not.toContain("SECRET_VALUE_ALPHA");
    expect(serialized).not.toContain("NEW_PRIVATE_FIELD");
    expect(serialized).not.toContain("PRIVATE_DEFAULT_999");
    expect(serialized).not.toContain("Enterprise");
    expect(controller.getRevision()).toBe(revBefore);
    expect(listener).not.toHaveBeenCalled();

    // Cancel preserves existing draft and subscriber state.
    controller.cancelImportPreview(preview);
    expect(controller.listFields()).toHaveLength(2);
    expect(listener).not.toHaveBeenCalled();
    expect(controller.applyImportPreview(preview)).toMatchObject({
      applied: false,
      reason: "validation_failed",
    });
  });

  it.each([
    { width: 0.004, appliedWidth: 0.01, changed: 0 },
    { width: 0.1, appliedWidth: 0.1, changed: 1 },
  ])("#4153 previews width $width as a change only if applied bounds differ", (testCase) => {
    const controller = new FormBuilderController();
    const original = controller.addField({
      id: "field",
      pageIndex: 0,
      type: "text",
      name: "Field",
      rect: { left: 0.2, top: 0.2, width: 0.01, height: 0.05 },
    });
    const incoming = { ...original, rect: { ...original.rect, width: testCase.width } };
    const preview = controller.previewImportJson(JSON.stringify([incoming]));
    expect(preview.ok).toBe(true);
    expect(preview.counts).toEqual({
      added: 0,
      changed: testCase.changed,
      removed: 0,
      unchanged: 1 - testCase.changed,
      totalIncoming: 1,
    });
    expect(controller.getField(original.id)).toEqual(original);
    expect(controller.applyImportPreview(preview)).toEqual({
      applied: true,
      drafts: [{ ...original, rect: { ...original.rect, width: testCase.appliedWidth } }],
    });
  });

  it("#1241 validates empty list, partial changes, stale review, failure rollback, and atomic apply", () => {
    const controller = seedController();
    const listener = vi.fn();
    controller.subscribe(listener);

    // Empty list is a valid replacement removing all existing drafts.
    const emptyPreview = controller.previewImportJson("[]");
    expect(emptyPreview.ok).toBe(true);
    expect(emptyPreview.counts).toEqual({
      added: 0,
      changed: 0,
      removed: 2,
      unchanged: 0,
      totalIncoming: 0,
    });
    controller.cancelImportPreview(emptyPreview);

    // Validation failures reuse existing rules and expose codes only (no raw values).
    const badJson = controller.previewImportJson('{ "leak": "TOP_SECRET_RAW"');
    expect(badJson.ok).toBe(false);
    expect(badJson.issueCodes).toEqual(["invalid_json"]);
    expect(JSON.stringify(badJson)).not.toContain("TOP_SECRET_RAW");

    const nonArray = controller.previewImportJson('{"name":"SECRET_OBJ"}');
    expect(nonArray.ok).toBe(false);
    expect(nonArray.issueCodes).toEqual(["invalid_format"]);
    expect(JSON.stringify(nonArray)).not.toContain("SECRET_OBJ");

    const invalidRules = controller.previewImportJson(
      JSON.stringify([
        {
          id: "a",
          pageIndex: 0,
          type: "text",
          name: "DUP_SECRET",
          rect: { left: 0.1, top: 0.1, width: 0.2, height: 0.05 },
        },
        {
          id: "b",
          pageIndex: 5,
          type: "text",
          name: "DUP_SECRET",
          rect: { left: 0.9, top: 0.1, width: 0.3, height: 0.05 },
        },
        {
          id: "c",
          pageIndex: 0,
          type: "select",
          name: "EMPTY_SELECT",
          rect: { left: 0.1, top: 0.2, width: 0.2, height: 0.05 },
          options: [],
        },
      ]),
      2,
    );
    expect(invalidRules.ok).toBe(false);
    expect(invalidRules.issueCodes).toEqual(
      expect.arrayContaining(["duplicate_name", "invalid_page", "invalid_rect", "missing_options"]),
    );
    expect(JSON.stringify(invalidRules)).not.toContain("DUP_SECRET");
    expect(JSON.stringify(invalidRules)).not.toContain("EMPTY_SELECT");
    expect(listener).not.toHaveBeenCalled();

    // Draft changes mid-review -> stale_preview prevents overwriting.
    const validPreview = controller.previewImportJson(
      JSON.stringify([
        {
          id: "field-1",
          pageIndex: 0,
          type: "text",
          name: "UPDATED_ALPHA",
          rect: { left: 0.1, top: 0.1, width: 0.3, height: 0.05 },
        },
      ]),
      2,
    );
    expect(validPreview.counts).toMatchObject({ added: 0, changed: 1, removed: 1, unchanged: 0 });
    controller.updateField("field-1", { defaultValue: "MID_REVIEW_EDIT" });
    listener.mockClear();
    const staleResult = controller.applyImportPreview(validPreview);
    expect(staleResult.applied).toBe(false);
    expect(staleResult.reason).toBe("stale_preview");
    expect(controller.getField("field-1")?.defaultValue).toBe("MID_REVIEW_EDIT");
    expect(listener).not.toHaveBeenCalled();

    // Fresh review & approval applies atomically with a single notification.
    const freshPreview = controller.previewImportJson("[]");
    const applied = controller.applyImportPreview(freshPreview);
    expect(applied.applied).toBe(true);
    expect(applied.drafts).toEqual([]);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("#1241 catches duplicate IDs and invalid radio export values without leaking tokens", () => {
    const controller = new FormBuilderController();
    const preview = controller.previewImportJson(
      JSON.stringify([
        {
          id: "r1",
          pageIndex: 0,
          type: "radio",
          name: "GROUP_SECRET",
          exportValue: "OPT_SECRET",
          rect: { left: 0.1, top: 0.1, width: 0.1, height: 0.05 },
        },
        {
          id: "r2",
          pageIndex: 0,
          type: "radio",
          name: "GROUP_SECRET",
          exportValue: "OPT_SECRET",
          rect: { left: 0.3, top: 0.1, width: 0.1, height: 0.05 },
        },
        {
          id: "r2",
          pageIndex: 0,
          type: "text",
          name: "DUP_ID_FIELD",
          rect: { left: 0.1, top: 0.3, width: 0.2, height: 0.05 },
        },
      ]),
    );
    expect(preview.ok).toBe(false);
    expect(preview.issueCodes).toEqual(
      expect.arrayContaining(["duplicate_export_value", "duplicate_id"]),
    );
    expect(JSON.stringify(preview)).not.toContain("GROUP_SECRET");
    expect(JSON.stringify(preview)).not.toContain("OPT_SECRET");
    expect(JSON.stringify(preview)).not.toContain("DUP_ID_FIELD");
  });

  it("#1526 finds open slots after deleting a middle field, fills without overlap, and reports full pages", () => {
    const placed = [
      {
        id: "f1",
        pageIndex: 0,
        type: "text" as const,
        name: "text_1",
        rect: { left: 0.1, top: 0.1, width: 0.3, height: 0.05 },
      },
      {
        id: "f3",
        pageIndex: 0,
        type: "text" as const,
        name: "text_3",
        rect: { left: 0.1, top: 0.26, width: 0.3, height: 0.05 },
      },
    ];
    const gap = findNextAvailableFieldRect(placed);
    expect(gap).toEqual({ left: 0.1, top: 0.18, width: 0.3, height: 0.05 });

    // Fill continuously up to 20 standard slots without any pairwise overlap.
    const all = [...placed];
    for (let i = 0; i < 18; i++) {
      const next = findNextAvailableFieldRect(all);
      expect(next).not.toBeNull();
      if (!next) break;
      for (const existing of all) {
        expect(rectsOverlap(existing.rect, next)).toBe(false);
      }
      all.push({
        id: `auto-${i}`,
        pageIndex: 0,
        type: "text",
        name: `auto_${i}`,
        rect: next,
      });
    }

    // Cover entire page with one large field -> no open space remains.
    const fullPage = [
      {
        id: "cover",
        pageIndex: 0,
        type: "text" as const,
        name: "cover",
        rect: { left: 0, top: 0, width: 1, height: 1 },
      },
    ];
    expect(findNextAvailableFieldRect(fullPage)).toBeNull();
  });

  it("provides matching ko/en form builder i18n keys without value placeholders in confirmations", () => {
    const koKeys = Object.keys(formBuilderKoUi).sort();
    const enKeys = Object.keys(formBuilderEnUi).sort();
    expect(koKeys).toEqual(enKeys);
    for (const key of koKeys) {
      const k = key as keyof typeof formBuilderKoUi;
      expect(koMessages.ui[k]).toBe(formBuilderKoUi[k]);
      expect(enMessages.ui[k]).toBe(formBuilderEnUi[k]);
      expect(formBuilderKoUi[k].length).toBeGreaterThan(0);
      expect(formBuilderEnUi[k].length).toBeGreaterThan(0);
    }
    expect(formBuilderKoUi.deleteFieldConfirmMessage).toContain("{page}");
    expect(formBuilderKoUi.deleteFieldConfirmMessage).toContain("{type}");
    expect(formBuilderKoUi.deleteFieldConfirmMessage).not.toContain("{name}");
    expect(formBuilderEnUi.deleteFieldConfirmMessage).toContain("{page}");
    expect(formBuilderEnUi.deleteFieldConfirmMessage).toContain("{type}");
    expect(formBuilderEnUi.deleteFieldConfirmMessage).not.toContain("{name}");
  });
});
