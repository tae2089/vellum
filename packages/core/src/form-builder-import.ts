import {
  type FormBuilderFieldType,
  type FormBuilderValidationIssue,
  type FormFieldDraft,
  validateFormFieldDrafts,
} from "./form-builder.js";
import { clampFieldRect } from "./form-builder-layout.js";
import type { NormalizedRect } from "./types.js";

const VALID_FIELD_TYPES = new Set<FormBuilderFieldType>([
  "text",
  "checkbox",
  "radio",
  "select",
  "signature",
]);

export interface FormBuilderImportDiffCounts {
  added: number;
  changed: number;
  removed: number;
  unchanged: number;
  totalIncoming: number;
}

export type FormBuilderImportIssueCode =
  | FormBuilderValidationIssue["code"]
  | "invalid_json"
  | "invalid_format"
  | "invalid_item"
  | "duplicate_id";

export interface FormBuilderImportValidationIssue {
  code: FormBuilderImportIssueCode;
  fieldIndex?: number;
  pageIndex?: number;
  fieldType?: FormBuilderFieldType;
}

/**
 * Privacy-safe preview of a pending JSON import (#1241).
 * Intentionally omits field names, values, options, export values, and raw JSON.
 */
export interface FormBuilderImportPreview {
  readonly token: string;
  readonly baseRevision: number;
  readonly ok: boolean;
  readonly counts: FormBuilderImportDiffCounts;
  readonly issues: readonly FormBuilderImportValidationIssue[];
  readonly issueCodes: readonly FormBuilderImportIssueCode[];
}

export interface FormBuilderImportApplyResult {
  applied: boolean;
  reason?: "validation_failed" | "stale_preview" | "cancelled";
  drafts: FormFieldDraft[];
}

export interface ParsedImportResult {
  preview: FormBuilderImportPreview;
  candidates: FormFieldDraft[] | null;
}

function emptyCounts(currentCount: number): FormBuilderImportDiffCounts {
  return {
    added: 0,
    changed: 0,
    removed: currentCount,
    unchanged: 0,
    totalIncoming: 0,
  };
}

function buildPreview(
  token: string,
  baseRevision: number,
  counts: FormBuilderImportDiffCounts,
  issues: FormBuilderImportValidationIssue[],
): FormBuilderImportPreview {
  const issueCodes = Array.from(new Set(issues.map((i) => i.code)));
  return {
    token,
    baseRevision,
    ok: issues.length === 0,
    counts,
    issues,
    issueCodes,
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseRect(raw: unknown): NormalizedRect | null {
  if (!isPlainObject(raw)) return null;
  const { left, top, width, height } = raw;
  if (
    typeof left !== "number" ||
    typeof top !== "number" ||
    typeof width !== "number" ||
    typeof height !== "number" ||
    !Number.isFinite(left) ||
    !Number.isFinite(top) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height)
  ) {
    return null;
  }
  return { left, top, width, height };
}

function parseOptionalString(value: unknown): string | undefined | null {
  if (value === undefined) return undefined;
  return typeof value === "string" ? value : null;
}

function parseOptionalBoolean(value: unknown): boolean | undefined | null {
  if (value === undefined) return undefined;
  return typeof value === "boolean" ? value : null;
}

function parseOptionalOptions(value: unknown): string[] | undefined | null {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === "string")) {
    return null;
  }
  return value.map((entry) => entry);
}

function parseCandidateDraft(raw: unknown): FormFieldDraft | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.id !== "string" || raw.id.trim().length === 0) return null;
  if (typeof raw.pageIndex !== "number" || !Number.isInteger(raw.pageIndex)) return null;
  if (typeof raw.type !== "string" || !VALID_FIELD_TYPES.has(raw.type as FormBuilderFieldType)) {
    return null;
  }
  if (typeof raw.name !== "string") return null;
  const rect = parseRect(raw.rect);
  const defaultValue = parseOptionalString(raw.defaultValue);
  const exportValue = parseOptionalString(raw.exportValue);
  const options = parseOptionalOptions(raw.options);
  const required = parseOptionalBoolean(raw.required);
  const readOnly = parseOptionalBoolean(raw.readOnly);
  if (
    !rect ||
    defaultValue === null ||
    exportValue === null ||
    options === null ||
    required === null ||
    readOnly === null
  ) {
    return null;
  }
  return {
    id: raw.id,
    pageIndex: raw.pageIndex,
    type: raw.type as FormBuilderFieldType,
    name: raw.name.trim(),
    rect,
    ...(defaultValue !== undefined ? { defaultValue } : {}),
    ...(exportValue !== undefined ? { exportValue } : {}),
    ...(options !== undefined ? { options } : {}),
    ...(required !== undefined ? { required } : {}),
    ...(readOnly !== undefined ? { readOnly } : {}),
  };
}

function areOptionsEqual(a?: readonly string[], b?: readonly string[]): boolean {
  const left = a ?? [];
  const right = b ?? [];
  if (left.length !== right.length) return false;
  return left.every((value, idx) => value === right[idx]);
}

function areDraftsEqual(a: FormFieldDraft, b: FormFieldDraft): boolean {
  return (
    a.pageIndex === b.pageIndex &&
    a.type === b.type &&
    a.name === b.name &&
    a.rect.left === b.rect.left &&
    a.rect.top === b.rect.top &&
    a.rect.width === b.rect.width &&
    a.rect.height === b.rect.height &&
    (a.defaultValue ?? "") === (b.defaultValue ?? "") &&
    (a.exportValue ?? "") === (b.exportValue ?? "") &&
    areOptionsEqual(a.options, b.options) &&
    Boolean(a.required) === Boolean(b.required) &&
    Boolean(a.readOnly) === Boolean(b.readOnly)
  );
}

function computeDiffCounts(
  currentDrafts: readonly FormFieldDraft[],
  incomingDrafts: readonly FormFieldDraft[],
): FormBuilderImportDiffCounts {
  const currentById = new Map(currentDrafts.map((d) => [d.id, d]));
  const incomingIds = new Set<string>();
  let added = 0;
  let changed = 0;
  let unchanged = 0;
  for (const draft of incomingDrafts) {
    incomingIds.add(draft.id);
    const prev = currentById.get(draft.id);
    if (!prev) added += 1;
    else if (areDraftsEqual(prev, draft)) unchanged += 1;
    else changed += 1;
  }
  let removed = 0;
  for (const prev of currentDrafts) {
    if (!incomingIds.has(prev.id)) removed += 1;
  }
  return { added, changed, removed, unchanged, totalIncoming: incomingDrafts.length };
}

function sanitizeValidationIssues(
  rawIssues: readonly FormBuilderValidationIssue[],
  candidates: readonly FormFieldDraft[],
): FormBuilderImportValidationIssue[] {
  const indexById = new Map(candidates.map((d, idx) => [d.id, idx]));
  return rawIssues.map((issue) => {
    const fieldIndex = indexById.get(issue.fieldId);
    const field = fieldIndex !== undefined ? candidates[fieldIndex] : undefined;
    return {
      code: issue.code,
      ...(fieldIndex !== undefined ? { fieldIndex } : {}),
      ...(field ? { pageIndex: field.pageIndex, fieldType: field.type } : {}),
    };
  });
}

/**
 * Parses and validates form design JSON against existing rules without mutating drafts (#1241).
 * The returned preview contains only counts and sanitized validation issue codes.
 */
export function parseAndValidateImportJson(
  json: string,
  currentDrafts: readonly FormFieldDraft[],
  baseRevision: number,
  token: string,
  pageCount?: number,
): ParsedImportResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json) as unknown;
  } catch {
    return {
      preview: buildPreview(token, baseRevision, emptyCounts(currentDrafts.length), [
        { code: "invalid_json" },
      ]),
      candidates: null,
    };
  }
  if (!Array.isArray(parsed)) {
    return {
      preview: buildPreview(token, baseRevision, emptyCounts(currentDrafts.length), [
        { code: "invalid_format" },
      ]),
      candidates: null,
    };
  }

  const issues: FormBuilderImportValidationIssue[] = [];
  const candidates: FormFieldDraft[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < parsed.length; i++) {
    const candidate = parseCandidateDraft(parsed[i]);
    if (!candidate) {
      issues.push({ code: "invalid_item", fieldIndex: i });
      continue;
    }
    if (seenIds.has(candidate.id)) {
      issues.push({
        code: "duplicate_id",
        fieldIndex: i,
        pageIndex: candidate.pageIndex,
        fieldType: candidate.type,
      });
      continue;
    }
    seenIds.add(candidate.id);
    candidates.push(candidate);
  }

  const validationIssues = validateFormFieldDrafts(candidates, pageCount);
  issues.push(...sanitizeValidationIssues(validationIssues, candidates));
  const normalizedDrafts =
    issues.length === 0
      ? candidates.map((draft) => ({ ...draft, rect: clampFieldRect(draft.rect) }))
      : null;
  const counts = computeDiffCounts(currentDrafts, normalizedDrafts ?? candidates);
  const preview = buildPreview(token, baseRevision, counts, issues);
  return { preview, candidates: normalizedDrafts };
}
