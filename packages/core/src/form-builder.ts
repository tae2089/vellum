import { concatBytes } from "./pdf-crypto.js";
import { parseIndirectObjects } from "./pdf-object-parser.js";
import type { NormalizedRect } from "./types.js";

export type FormBuilderFieldType = "text" | "checkbox" | "radio" | "select" | "signature";

export interface FormFieldDraft {
  id: string;
  pageIndex: number;
  type: FormBuilderFieldType;
  name: string;
  rect: NormalizedRect;
  defaultValue?: string;
  options?: string[];
  required?: boolean;
  readOnly?: boolean;
}

export interface FormBuilderValidationIssue {
  fieldId: string;
  code: "empty_name" | "duplicate_name" | "invalid_rect" | "missing_options";
  message: string;
}

const ASCII_ENCODER = new TextEncoder();

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function clampRect(rect: NormalizedRect): NormalizedRect {
  const left = clamp01(rect.left);
  const top = clamp01(rect.top);
  const width = Math.max(0.01, Math.min(1 - left, Number.isFinite(rect.width) ? rect.width : 0.1));
  const height = Math.max(
    0.01,
    Math.min(1 - top, Number.isFinite(rect.height) ? rect.height : 0.04),
  );
  return { left, top, width, height };
}

function escapePdfLiteral(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");
}

export function validateFormFieldDrafts(
  drafts: readonly FormFieldDraft[],
): FormBuilderValidationIssue[] {
  const issues: FormBuilderValidationIssue[] = [];
  const seenNames = new Set<string>();
  for (const field of drafts) {
    const trimmed = field.name.trim();
    if (trimmed.length === 0) {
      issues.push({
        fieldId: field.id,
        code: "empty_name",
        message: "Field name cannot be empty.",
      });
    } else if (seenNames.has(trimmed)) {
      issues.push({
        fieldId: field.id,
        code: "duplicate_name",
        message: `Duplicate field name: "${trimmed}".`,
      });
    } else {
      seenNames.add(trimmed);
    }
    if (field.rect.width <= 0 || field.rect.height <= 0) {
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

export class FormBuilderController {
  private drafts: FormFieldDraft[] = [];
  private readonly listeners = new Set<(drafts: FormFieldDraft[]) => void>();

  addField(draft: FormFieldDraft): FormFieldDraft {
    const normalized: FormFieldDraft = {
      ...draft,
      name: draft.name.trim(),
      rect: clampRect(draft.rect),
      ...(draft.options ? { options: [...draft.options] } : {}),
    };
    this.drafts = [...this.drafts.filter((d) => d.id !== normalized.id), normalized];
    this.notify();
    return normalized;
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
    this.notify();
    return next;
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
    if (removed) this.notify();
    return removed;
  }

  getField(id: string): FormFieldDraft | undefined {
    return this.drafts.find((d) => d.id === id);
  }

  listFields(pageIndex?: number): FormFieldDraft[] {
    const items =
      pageIndex === undefined ? this.drafts : this.drafts.filter((d) => d.pageIndex === pageIndex);
    return items.map((d) => ({
      ...d,
      rect: { ...d.rect },
      ...(d.options ? { options: [...d.options] } : {}),
    }));
  }

  validate(): FormBuilderValidationIssue[] {
    return validateFormFieldDrafts(this.drafts);
  }

  toJson(): string {
    return JSON.stringify(this.listFields());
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
    this.notify();
    return this.listFields();
  }

  subscribe(listener: (drafts: FormFieldDraft[]) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    const snapshot = this.listFields();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }
}

function decodeLatin1(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += String.fromCharCode(bytes[i] ?? 0);
  }
  return out;
}

function fieldTypeToken(type: FormBuilderFieldType): string {
  switch (type) {
    case "text":
      return "/Tx";
    case "checkbox":
    case "radio":
      return "/Btn";
    case "select":
      return "/Ch";
    case "signature":
      return "/Sig";
  }
}

function fieldFlags(draft: FormFieldDraft): number {
  let flags = 0;
  if (draft.readOnly) flags |= 1;
  if (draft.required) flags |= 2;
  if (draft.type === "radio") flags |= 32768;
  if (draft.type === "select") flags |= 131072;
  return flags;
}

function buildWidgetDict(
  draft: FormFieldDraft,
  pageObjNum: number,
  pageWidth: number,
  pageHeight: number,
): string {
  const x1 = Number((draft.rect.left * pageWidth).toFixed(2));
  const y2 = Number(((1 - draft.rect.top) * pageHeight).toFixed(2));
  const x2 = Number(((draft.rect.left + draft.rect.width) * pageWidth).toFixed(2));
  const y1 = Number(((1 - draft.rect.top - draft.rect.height) * pageHeight).toFixed(2));
  const parts = [
    "/Type /Annot",
    "/Subtype /Widget",
    `/FT ${fieldTypeToken(draft.type)}`,
    `/T (${escapePdfLiteral(draft.name)})`,
    `/Rect [${x1} ${y1} ${x2} ${y2}]`,
    `/P ${pageObjNum} 0 R`,
    "/F 4",
    `/Ff ${fieldFlags(draft)}`,
  ];
  if (draft.defaultValue !== undefined && draft.defaultValue !== "") {
    parts.push(`/V (${escapePdfLiteral(draft.defaultValue)})`);
  }
  if (draft.type === "select" && draft.options && draft.options.length > 0) {
    const opts = draft.options.map((o) => `(${escapePdfLiteral(o)})`).join(" ");
    parts.push(`/Opt [${opts}]`);
  }
  return `<< ${parts.join(" ")} >>`;
}

function findPageObjectNumbers(latin1: string): number[] {
  const matches = [...latin1.matchAll(/(\d+)\s+\d+\s+obj\b[\s\S]*?\/Type\s*\/Page\b(?!s)/g)];
  return matches.map((m) => Number.parseInt(m[1] ?? "0", 10)).filter((n) => n > 0);
}

/**
 * Appends real AcroForm `/Subtype /Widget` annotations and a catalog `/AcroForm` dictionary
 * as an incremental PDF update so PDFium reopens the fields as interactive AcroForm widgets.
 */
export function appendAcroFormFieldsToPdf(
  pdfBytes: Uint8Array,
  drafts: readonly FormFieldDraft[],
  pageSizes: readonly { width: number; height: number }[],
): Uint8Array {
  if (drafts.length === 0) return pdfBytes;
  const latin1 = decodeLatin1(pdfBytes);
  const rootMatch = latin1.match(/\/Root\s+(\d+)\s+\d+\s+R/);
  const rootObjNum = rootMatch?.[1] ? Number.parseInt(rootMatch[1], 10) : 1;
  const prevMatches = [...latin1.matchAll(/startxref\s+(\d+)/g)];
  const prevXref = prevMatches.at(-1)?.[1]
    ? Number.parseInt(prevMatches.at(-1)?.[1] ?? "0", 10)
    : 0;
  const objects = parseIndirectObjects(pdfBytes);
  let nextObjNum =
    Math.max(
      objects.reduce((m, o) => Math.max(m, o.objectNumber), 0),
      rootObjNum,
    ) + 1;
  const pageObjNums = findPageObjectNumbers(latin1);

  const chunks: Uint8Array[] = [pdfBytes];
  let cursor = pdfBytes.byteLength;
  const entries: Array<{ objNum: number; offset: number }> = [];
  if (pdfBytes.length > 0 && pdfBytes[pdfBytes.length - 1] !== 0x0a) {
    chunks.push(ASCII_ENCODER.encode("\n"));
    cursor += 1;
  }
  const pushObj = (objNum: number, body: string): void => {
    const raw = ASCII_ENCODER.encode(`${objNum} 0 obj\n${body}\nendobj\n`);
    entries.push({ objNum, offset: cursor });
    chunks.push(raw);
    cursor += raw.byteLength;
  };

  const fieldRefs: number[] = [];
  const annotsByPage = new Map<number, number[]>();
  for (const draft of drafts) {
    const pageObjNum = pageObjNums[draft.pageIndex] ?? pageObjNums[0] ?? 3;
    const size = pageSizes[draft.pageIndex] ?? { width: 612, height: 792 };
    const widgetObjNum = nextObjNum++;
    pushObj(widgetObjNum, buildWidgetDict(draft, pageObjNum, size.width, size.height));
    fieldRefs.push(widgetObjNum);
    const list = annotsByPage.get(pageObjNum) ?? [];
    list.push(widgetObjNum);
    annotsByPage.set(pageObjNum, list);
  }

  for (const [pageObjNum, widgetNums] of annotsByPage) {
    const refs = widgetNums.map((n) => `${n} 0 R`).join(" ");
    pushObj(pageObjNum, `<< /Type /Page /Annots [${refs}] >>`);
  }

  const allFieldRefs = fieldRefs.map((n) => `${n} 0 R`).join(" ");
  pushObj(
    rootObjNum,
    `<< /Type /Catalog /AcroForm << /Fields [${allFieldRefs}] /NeedAppearances true >> >>`,
  );

  const xrefOffset = cursor;
  const xrefLines = ["xref"];
  for (const entry of entries) {
    xrefLines.push(`${entry.objNum} 1`, `${String(entry.offset).padStart(10, "0")} 00000 n `);
  }
  xrefLines.push(
    "trailer",
    `<< /Size ${nextObjNum} /Root ${rootObjNum} 0 R /Prev ${prevXref} >>`,
    "startxref",
    String(xrefOffset),
    "%%EOF\n",
  );
  chunks.push(ASCII_ENCODER.encode(xrefLines.join("\n")));
  return concatBytes(chunks);
}
