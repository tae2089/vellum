import { VellumError } from "./errors.js";
import type { FormFieldDraft } from "./form-builder.js";
import {
  normalizedRectToPdfRect,
  resolveOrderedPageObjNums,
  resolvePageGeometry,
} from "./form-pdf-geometry.js";
import { appendRadioGroup } from "./form-pdf-radio.js";
import {
  assertPdfObjectNumber,
  buildClassicTrailer,
  readIncrementalSource,
  xrefReference,
} from "./pdf-classic-xref.js";
import { encodePdfUnicodeString } from "./pdf-dict-strip.js";
import { appendPdfArrayValues, editDictionary, updateDictionary } from "./pdf-edit-array.js";
import { joinPdfEdit, PdfEditBudget } from "./pdf-edit-budget.js";
import {
  appendUniquePdfRefs,
  collectAcroFormFieldNames,
  pickUniqueFieldName,
  resolveCatalogAcroFormDict,
} from "./pdf-form-fields-array.js";
import { hasTrailerEncryptEntry } from "./pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "./pdf-raw-latin1.js";

function fieldFlags(draft: FormFieldDraft): number {
  let flags = 0;
  if (draft.readOnly) flags |= 1;
  if (draft.required) flags |= 2;
  if (draft.type === "radio") flags |= 32768;
  if (draft.type === "select") flags |= 131072;
  return flags;
}

function fieldTypeToken(type: FormFieldDraft["type"]): string {
  if (type === "checkbox" || type === "radio") return "/Btn";
  if (type === "select") return "/Ch";
  if (type === "signature") return "/Sig";
  return "/Tx";
}

function parseToggleDefaultChecked(defaultValue: string | undefined, fieldName: string): boolean {
  if (defaultValue === undefined || defaultValue === "") return false;
  const norm = defaultValue.trim().toLowerCase();
  if (norm === "yes" || norm === "true" || norm === "1" || norm === "on") return true;
  if (norm === "off" || norm === "false" || norm === "0") return false;
  throw new VellumError(
    "PAGE_OPERATION_FAILED",
    `Unsupported default value "${defaultValue}" for toggle field "${fieldName}".`,
  );
}

function buildToggleAppearanceStreams(
  width: number,
  height: number,
  isRadio: boolean,
  allocObjNum: () => number,
  pushObj: (objNum: number, body: string) => void,
): { onObj: number; offObj: number } {
  const w = Math.max(8, Math.round(width));
  const h = Math.max(8, Math.round(height));
  const onBody = isRadio
    ? `q 1 g 0 0 ${w} ${h} re f 0 g 0 0 ${w} ${h} re S 0.2 0.45 0.85 rg ${Math.round(w * 0.25)} ${Math.round(h * 0.25)} ${Math.round(w * 0.5)} ${Math.round(h * 0.5)} re f Q`
    : `q 1 g 0 0 ${w} ${h} re f 0 g 0 0 ${w} ${h} re S 1.5 w 2 ${Math.round(h * 0.5)} m ${Math.round(w * 0.42)} 2 l ${w - 2} ${h - 2} l S Q`;
  const offBody = `q 1 g 0 0 ${w} ${h} re f 0 g 0 0 ${w} ${h} re S Q`;
  const onObj = allocObjNum();
  pushObj(
    onObj,
    `<< /Type /XObject /Subtype /Form /BBox [0 0 ${w} ${h}] /Length ${onBody.length} >>\nstream\n${onBody}\nendstream`,
  );
  const offObj = allocObjNum();
  pushObj(
    offObj,
    `<< /Type /XObject /Subtype /Form /BBox [0 0 ${w} ${h}] /Length ${offBody.length} >>\nstream\n${offBody}\nendstream`,
  );
  return { onObj, offObj };
}

function buildWidgetDict(
  draft: FormFieldDraft,
  pageRef: string,
  pdfRect: [number, number, number, number],
  allocObjNum: () => number,
  pushObj: (objNum: number, body: string) => void,
): string {
  const [x1, y1, x2, y2] = pdfRect;
  const parts = [
    "/Type /Annot",
    "/Subtype /Widget",
    `/FT ${fieldTypeToken(draft.type)}`,
    `/T ${encodePdfUnicodeString(draft.name)}`,
    `/Rect [${x1} ${y1} ${x2} ${y2}]`,
    `/P ${pageRef}`,
    "/F 4",
    `/Ff ${fieldFlags(draft)}`,
  ];
  if (draft.type === "checkbox" || draft.type === "radio") {
    const checked = parseToggleDefaultChecked(draft.defaultValue, draft.name);
    const state = checked ? "/Yes" : "/Off";
    const { onObj, offObj } = buildToggleAppearanceStreams(
      x2 - x1,
      y2 - y1,
      draft.type === "radio",
      allocObjNum,
      pushObj,
    );
    parts.push(
      `/V ${state}`,
      `/AS ${state}`,
      `/AP << /N << /Yes ${onObj} 0 R /Off ${offObj} 0 R >> >>`,
    );
  } else if (draft.defaultValue !== undefined && draft.defaultValue !== "") {
    parts.push(`/V ${encodePdfUnicodeString(draft.defaultValue)}`);
  }
  if (draft.type === "select" && draft.options && draft.options.length > 0) {
    const opts = draft.options.map((o) => encodePdfUnicodeString(o)).join(" ");
    parts.push(`/Opt [${opts}]`);
  }
  return `<< ${parts.join(" ")} >>`;
}

function mergeCatalogAcroForm(
  rootBody: string,
  newFieldRefs: readonly string[],
  objMap: ReadonlyMap<number, string>,
  pushObj: (objNum: number, body: string) => void,
  rootObjNum: number,
  generations: ReadonlyMap<number, number>,
): void {
  const catalog = editDictionary(rootBody);
  const { objNum, dict, fields } = resolveCatalogAcroFormDict(catalog, objMap, generations);
  const result = appendUniquePdfRefs(
    dict,
    "Fields",
    newFieldRefs,
    objMap,
    generations,
    pushObj,
    "AcroForm /Fields",
  );
  let updated = result.dict;
  let dictChanged = result.updatedInline;
  if (!fields.has("NeedAppearances")) {
    updated = updateDictionary(updated, new Map([["NeedAppearances", "true"]]));
    dictChanged = true;
  }
  if (!dictChanged) return;
  if (objNum !== null) pushObj(objNum, updated);
  else pushObj(rootObjNum, updateDictionary(catalog, new Map([["AcroForm", updated]])));
}

function deduplicateDraftsAgainstExisting(
  drafts: readonly FormFieldDraft[],
  rootBody: string,
  objMap: ReadonlyMap<number, string>,
  generations: ReadonlyMap<number, number>,
): FormFieldDraft[] {
  const catalog = editDictionary(rootBody);
  const acro = resolveCatalogAcroFormDict(catalog, objMap, generations);
  const usedNames = acro.exists
    ? collectAcroFormFieldNames(acro.dict, objMap, generations)
    : new Set<string>();
  const reserved = new Set(drafts.map((d) => d.name));
  const nextSuffix = new Map<string, number>();
  const radioGroupNames = new Map<string, string>();
  return drafts.map((draft) => {
    if (draft.type === "radio") {
      const existingGroupName = radioGroupNames.get(draft.name);
      if (existingGroupName !== undefined) return { ...draft, name: existingGroupName };
      const unique = pickUniqueFieldName(draft.name, usedNames, reserved, nextSuffix);
      radioGroupNames.set(draft.name, unique);
      return unique === draft.name ? draft : { ...draft, name: unique };
    }
    const unique = pickUniqueFieldName(draft.name, usedNames, reserved, nextSuffix);
    return unique === draft.name ? draft : { ...draft, name: unique };
  });
}

function validateDraftsAndGroupRadios(
  drafts: readonly FormFieldDraft[],
  pageCount: number,
): Map<string, FormFieldDraft[]> {
  const radioGroups = new Map<string, FormFieldDraft[]>();
  for (const draft of drafts) {
    if (!Number.isInteger(draft.pageIndex) || draft.pageIndex < 0 || draft.pageIndex >= pageCount) {
      throw new VellumError(
        "INVALID_PAGE_INDEX",
        `Invalid page index ${draft.pageIndex} for form field "${draft.name}".`,
      );
    }
    if (draft.type === "radio") {
      const grp = radioGroups.get(draft.name) ?? [];
      grp.push(draft);
      radioGroups.set(draft.name, grp);
    }
  }
  return radioGroups;
}

function appendSingleFormField(
  draft: FormFieldDraft,
  pageObjNums: readonly number[],
  pageSizes: readonly { width: number; height: number }[],
  objMap: ReadonlyMap<number, string>,
  generations: ReadonlyMap<number, number>,
  allocObjNum: () => number,
  pushObj: (objNum: number, body: string) => void,
  annotsByPage: Map<number, string[]>,
): string {
  const pageObjNum = pageObjNums[draft.pageIndex];
  if (pageObjNum === undefined || !objMap.has(pageObjNum)) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Cannot locate page ${draft.pageIndex + 1} to add form field.`,
    );
  }
  const size = pageSizes[draft.pageIndex] ?? { width: 612, height: 792 };
  const geom = resolvePageGeometry(pageObjNum, objMap, size);
  const pdfRect = normalizedRectToPdfRect(draft.rect, geom);
  const widgetObjNum = allocObjNum();
  const pageRef = xrefReference(pageObjNum, generations);
  pushObj(widgetObjNum, buildWidgetDict(draft, pageRef, pdfRect, allocObjNum, pushObj));
  const ref = `${widgetObjNum} 0 R`;
  const list = annotsByPage.get(pageObjNum) ?? [];
  list.push(ref);
  annotsByPage.set(pageObjNum, list);
  return ref;
}

function appendFormWidgetsAndAnnots(
  drafts: readonly FormFieldDraft[],
  pageObjNums: readonly number[],
  pageSizes: readonly { width: number; height: number }[],
  objMap: ReadonlyMap<number, string>,
  generations: ReadonlyMap<number, number>,
  allocObjNum: () => number,
  pushObj: (objNum: number, body: string) => void,
): string[] {
  const fieldRefs: string[] = [];
  const annotsByPage = new Map<number, string[]>();
  const radioGroups = validateDraftsAndGroupRadios(drafts, pageObjNums.length);
  const emittedRadioGroups = new Set<string>();
  for (const draft of drafts) {
    const grp = draft.type === "radio" ? radioGroups.get(draft.name) : undefined;
    if (grp && grp.length >= 2) {
      if (!emittedRadioGroups.has(draft.name)) {
        emittedRadioGroups.add(draft.name);
        fieldRefs.push(
          appendRadioGroup(
            draft.name,
            grp,
            pageObjNums,
            pageSizes,
            objMap,
            allocObjNum,
            pushObj,
            buildToggleAppearanceStreams,
            annotsByPage,
            generations,
          ),
        );
      }
      continue;
    }
    fieldRefs.push(
      appendSingleFormField(
        draft,
        pageObjNums,
        pageSizes,
        objMap,
        generations,
        allocObjNum,
        pushObj,
        annotsByPage,
      ),
    );
  }
  for (const [pageObjNum, widgetRefs] of annotsByPage) {
    const existingPageBody = objMap.get(pageObjNum);
    // Localize the update to this page even when the array is shared (#585).
    if (existingPageBody) {
      pushObj(
        pageObjNum,
        appendPdfArrayValues(existingPageBody, "Annots", widgetRefs, objMap, generations),
      );
    }
  }
  return fieldRefs;
}

/**
 * Appends real AcroForm `/Subtype /Widget` annotations as a non-destructive incremental PDF update,
 * handling indirect `/Kids` (#584), shared `/Annots` (#585), inherited `/CropBox` (#586),
 * inherited `/Rotate` (#537), out-of-range page rejection (#587), and toggle defaults (#588).
 */
export function appendAcroFormFieldsToPdf(
  pdfBytes: Uint8Array,
  drafts: readonly FormFieldDraft[],
  pageSizes: readonly { width: number; height: number }[],
): Uint8Array {
  if (drafts.length === 0) return pdfBytes;
  const latin1 = decodeRawLatin1(pdfBytes);
  if (hasTrailerEncryptEntry(latin1)) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "appendAcroFormFieldsToPdf cannot incrementally update an encrypted PDF; decrypt the document first.",
    );
  }
  const { objects, rootObjNum, generations, size, trailer } = readIncrementalSource(pdfBytes);
  const objMap = new Map(objects.map((obj) => [obj.objectNumber, decodeRawLatin1(obj.bodyBytes)]));
  const rootBody = objMap.get(rootObjNum);
  if (!rootBody) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot add form fields: catalog object is not directly accessible (compressed /ObjStm).",
    );
  }
  let nextObjNum = size;
  const pageObjNums = resolveOrderedPageObjNums(rootObjNum, objMap);
  const budget = new PdfEditBudget(pdfBytes.length, drafts.length);
  const chunks: Uint8Array[] = [pdfBytes];
  let cursor = pdfBytes.byteLength;
  const offsets = new Map<number, number>();
  if (pdfBytes.length > 0 && pdfBytes[pdfBytes.length - 1] !== 0x0a) {
    chunks.push(encodeRawLatin1("\n"));
    cursor += 1;
  }
  const pushObj = (objNum: number, body: string): void => {
    assertPdfObjectNumber(objNum);
    if (objMap.has(objNum)) budget.retain(body);
    const gen = generations.get(objNum) ?? 0;
    const raw = encodeRawLatin1(`${objNum} ${gen} obj\n${body}\nendobj\n`);
    offsets.set(objNum, cursor);
    chunks.push(raw);
    cursor += raw.byteLength;
  };
  const uniqueDrafts = deduplicateDraftsAgainstExisting(drafts, rootBody, objMap, generations);
  const fieldRefs = appendFormWidgetsAndAnnots(
    uniqueDrafts,
    pageObjNums,
    pageSizes,
    objMap,
    generations,
    () => nextObjNum++,
    pushObj,
  );
  mergeCatalogAcroForm(rootBody, fieldRefs, objMap, pushObj, rootObjNum, generations);
  chunks.push(buildClassicTrailer(offsets, generations, cursor, { ...trailer, size: nextObjNum }));
  return joinPdfEdit(chunks);
}
