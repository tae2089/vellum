import {
  type FormBuilderImportApplyResult,
  type FormBuilderImportPreview,
  parseAndValidateImportJson,
} from "./form-builder-import.js";
import { findNextAvailableFieldRect, rectsOverlap } from "./form-builder-layout.js";
import { encodePdfNameToken } from "./form-pdf-radio.js";
import type { NormalizedRect } from "./types.js";

export type FormBuilderFieldType = "text" | "checkbox" | "radio" | "select" | "signature";

export interface FormFieldDraft {
  id: string;
  pageIndex: number;
  type: FormBuilderFieldType;
  name: string;
  rect: NormalizedRect;
  defaultValue?: string;
  exportValue?: string;
  options?: string[];
  required?: boolean;
  readOnly?: boolean;
}

export interface FormBuilderValidationIssue {
  fieldId: string;
  code:
    | "empty_name"
    | "duplicate_name"
    | "duplicate_export_value"
    | "invalid_rect"
    | "invalid_page"
    | "missing_options";
  message: string;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

/** Clamps a normalized rect so the entire box stays within `[0..1] x [0..1]` (#587). */
function clampRect(rect: NormalizedRect): NormalizedRect {
  const left = Math.max(0, Math.min(0.99, clamp01(rect.left)));
  const top = Math.max(0, Math.min(0.99, clamp01(rect.top)));
  const width = Math.max(0.01, Math.min(1 - left, Number.isFinite(rect.width) ? rect.width : 0.1));
  const height = Math.max(
    0.01,
    Math.min(1 - top, Number.isFinite(rect.height) ? rect.height : 0.04),
  );
  return { left, top, width, height };
}

function checkRadioExportDuplicate(
  field: FormFieldDraft,
  trimmed: string,
  radioExportsByName: Map<string, Set<string>>,
  issues: FormBuilderValidationIssue[],
): void {
  if (field.type !== "radio") return;
  let groupSet = radioExportsByName.get(trimmed);
  if (!groupSet) {
    groupSet = new Set();
    radioExportsByName.set(trimmed, groupSet);
  }
  const rawExport = field.exportValue ?? field.options?.[0] ?? `Option${groupSet.size + 1}`;
  const token = encodePdfNameToken(rawExport);
  if (groupSet.has(token)) {
    issues.push({
      fieldId: field.id,
      code: "duplicate_export_value",
      message: `Duplicate radio export value "${rawExport}" in group "${trimmed}".`,
    });
  } else {
    groupSet.add(token);
  }
}

export function validateFormFieldDrafts(
  drafts: readonly FormFieldDraft[],
  pageCount?: number,
): FormBuilderValidationIssue[] {
  const issues: FormBuilderValidationIssue[] = [];
  const seenTypesByName = new Map<string, FormBuilderFieldType>();
  const radioExportsByName = new Map<string, Set<string>>();
  for (const field of drafts) {
    const trimmed = field.name.trim();
    if (trimmed.length === 0) {
      issues.push({
        fieldId: field.id,
        code: "empty_name",
        message: "Field name cannot be empty.",
      });
    } else {
      const prevType = seenTypesByName.get(trimmed);
      // Multiple radio buttons sharing the same name form one radio group (#931).
      if (prevType !== undefined && !(prevType === "radio" && field.type === "radio")) {
        issues.push({
          fieldId: field.id,
          code: "duplicate_name",
          message: `Duplicate field name: "${trimmed}".`,
        });
      } else {
        seenTypesByName.set(trimmed, field.type);
      }
      checkRadioExportDuplicate(field, trimmed, radioExportsByName, issues);
    }
    if (
      !Number.isInteger(field.pageIndex) ||
      field.pageIndex < 0 ||
      (pageCount !== undefined && field.pageIndex >= pageCount)
    ) {
      issues.push({
        fieldId: field.id,
        code: "invalid_page",
        message: `Invalid page index ${field.pageIndex} for "${field.name}".`,
      });
    }
    const { left, top, width, height } = field.rect;
    if (
      left < 0 ||
      top < 0 ||
      width <= 0 ||
      height <= 0 ||
      left + width > 1.0001 ||
      top + height > 1.0001
    ) {
      issues.push({
        fieldId: field.id,
        code: "invalid_rect",
        message: `Invalid field bounds for "${field.name}".`,
      });
    }
    if (field.type === "select" && (!field.options || field.options.length === 0)) {
      issues.push({
        fieldId: field.id,
        code: "missing_options",
        message: `Select field "${field.name}" must define at least one option.`,
      });
    }
  }
  return issues;
}

function snapshotField(draft: FormFieldDraft): FormFieldDraft {
  return {
    ...draft,
    rect: { ...draft.rect },
    ...(draft.options ? { options: [...draft.options] } : {}),
  };
}

/** Returned field drafts are detached snapshots. Use controller methods to edit drafts. */
export class FormBuilderController {
  private drafts: FormFieldDraft[] = [];
  private revision = 0;
  private importTokenSeq = 1;
  private readonly pendingImports = new Map<
    string,
    { drafts: FormFieldDraft[]; baseRevision: number }
  >();
  private readonly listeners = new Set<(drafts: FormFieldDraft[]) => void>();

  static rectsOverlap(a: NormalizedRect, b: NormalizedRect): boolean {
    return rectsOverlap(a, b);
  }

  static findNextAvailableRect(
    fieldsOnPage: readonly FormFieldDraft[],
    size?: { width?: number; height?: number },
  ): NormalizedRect | null {
    return findNextAvailableFieldRect(fieldsOnPage, size);
  }

  getRevision(): number {
    return this.revision;
  }

  addField(draft: FormFieldDraft): FormFieldDraft {
    const normalized: FormFieldDraft = {
      ...draft,
      name: draft.name.trim(),
      rect: clampRect(draft.rect),
      ...(draft.options ? { options: [...draft.options] } : {}),
    };
    this.drafts = [...this.drafts.filter((d) => d.id !== normalized.id), normalized];
    this.bumpRevision();
    this.notify();
    return snapshotField(normalized);
  }

  updateField(id: string, patch: Partial<Omit<FormFieldDraft, "id">>): FormFieldDraft | null {
    const idx = this.drafts.findIndex((d) => d.id === id);
    if (idx === -1) return null;
    const prev = this.drafts[idx] as FormFieldDraft;
    const next: FormFieldDraft = {
      ...prev,
      ...patch,
      id: prev.id,
      name: (patch.name ?? prev.name).trim(),
      rect: patch.rect ? clampRect(patch.rect) : prev.rect,
      ...(patch.options
        ? { options: [...patch.options] }
        : prev.options
          ? { options: [...prev.options] }
          : {}),
    };
    this.drafts = [...this.drafts.slice(0, idx), next, ...this.drafts.slice(idx + 1)];
    this.bumpRevision();
    this.notify();
    return snapshotField(next);
  }

  moveField(id: string, left: number, top: number): FormFieldDraft | null {
    const existing = this.getField(id);
    if (!existing) return null;
    return this.updateField(id, { rect: { ...existing.rect, left, top } });
  }

  resizeField(id: string, width: number, height: number): FormFieldDraft | null {
    const existing = this.getField(id);
    if (!existing) return null;
    return this.updateField(id, { rect: { ...existing.rect, width, height } });
  }

  removeField(id: string): boolean {
    const prevLen = this.drafts.length;
    this.drafts = this.drafts.filter((d) => d.id !== id);
    const removed = this.drafts.length !== prevLen;
    if (removed) {
      this.bumpRevision();
      this.notify();
    }
    return removed;
  }

  getField(id: string): FormFieldDraft | undefined {
    const draft = this.drafts.find((d) => d.id === id);
    return draft ? snapshotField(draft) : undefined;
  }

  listFields(pageIndex?: number): FormFieldDraft[] {
    const items =
      pageIndex === undefined ? this.drafts : this.drafts.filter((d) => d.pageIndex === pageIndex);
    return items.map(snapshotField);
  }

  validate(pageCount?: number): FormBuilderValidationIssue[] {
    return validateFormFieldDrafts(this.drafts, pageCount);
  }

  toJson(): string {
    return JSON.stringify(this.listFields());
  }

  /**
   * Validates incoming JSON and computes diff counts without mutating drafts (#1241).
   * The returned preview omits field names, values, options, and raw JSON.
   */
  previewImportJson(json: string, pageCount?: number): FormBuilderImportPreview {
    const token = `import-${this.importTokenSeq++}`;
    const { preview, candidates } = parseAndValidateImportJson(
      json,
      this.drafts,
      this.revision,
      token,
      pageCount,
    );
    if (preview.ok && candidates) {
      this.pendingImports.set(token, {
        drafts: candidates.map(snapshotField),
        baseRevision: this.revision,
      });
    }
    return preview;
  }

  /** Applies a previously validated import preview atomically if the draft is unchanged (#1241). */
  applyImportPreview(preview: FormBuilderImportPreview): FormBuilderImportApplyResult {
    const entry = this.pendingImports.get(preview.token);
    this.pendingImports.delete(preview.token);
    if (!preview.ok) {
      return { applied: false, reason: "validation_failed", drafts: this.listFields() };
    }
    if (preview.baseRevision !== this.revision) {
      return { applied: false, reason: "stale_preview", drafts: this.listFields() };
    }
    if (!entry) {
      return { applied: false, reason: "validation_failed", drafts: this.listFields() };
    }
    if (entry.baseRevision !== this.revision) {
      return { applied: false, reason: "stale_preview", drafts: this.listFields() };
    }
    this.drafts = entry.drafts.map((d) => ({
      ...d,
      name: d.name.trim(),
      rect: clampRect(d.rect),
      ...(d.options ? { options: [...d.options] } : {}),
    }));
    this.bumpRevision();
    this.notify();
    return { applied: true, drafts: this.listFields() };
  }

  /** Discards a pending import preview without changing drafts or notifying listeners (#1241). */
  cancelImportPreview(preview: FormBuilderImportPreview): void {
    this.pendingImports.delete(preview.token);
  }

  fromJson(json: string): FormFieldDraft[] {
    const parsed = JSON.parse(json) as unknown;
    if (!Array.isArray(parsed)) {
      throw new Error("Form builder JSON must be an array of FormFieldDraft items.");
    }
    this.drafts = parsed.map((item) => {
      const d = item as FormFieldDraft;
      return {
        ...d,
        name: String(d.name ?? "").trim(),
        rect: clampRect(d.rect),
        ...(Array.isArray(d.options) ? { options: d.options.map(String) } : {}),
      };
    });
    this.bumpRevision();
    this.notify();
    return this.listFields();
  }

  subscribe(listener: (drafts: FormFieldDraft[]) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private bumpRevision(): void {
    this.revision += 1;
    this.pendingImports.clear();
  }

  private notify(): void {
    const snapshot = this.listFields();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }
}

export type {
  FormBuilderImportApplyResult,
  FormBuilderImportDiffCounts,
  FormBuilderImportIssueCode,
  FormBuilderImportPreview,
  FormBuilderImportValidationIssue,
} from "./form-builder-import.js";
export {
  DEFAULT_FIELD_HEIGHT,
  DEFAULT_FIELD_WIDTH,
  findNextAvailableFieldRect,
  rectsOverlap,
} from "./form-builder-layout.js";
export { appendAcroFormFieldsToPdf } from "./form-pdf-writer.js";
