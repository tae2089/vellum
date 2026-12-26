import { VellumError } from "./errors.js";
import type { FormFieldDraft } from "./form-builder.js";
import {
  normalizedRectToPdfRect,
  resolveOrderedPageObjNums,
  resolvePageGeometry,
} from "./form-pdf-geometry.js";
import { appendRadioGroup } from "./form-pdf-radio.js";
import { assertPdfObjectNumber, parseRewriteObjects, xrefReference } from "./pdf-classic-xref.js";
import { concatBytes } from "./pdf-crypto.js";
import { encodePdfUnicodeString, findBalancedDictRange } from "./pdf-dict-strip.js";
import { hasTrailerEncryptEntry } from "./pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "./pdf-raw-latin1.js";
import { pdfReferenceStrings } from "./pdf-reference-scan.js";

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

function parseLatestObjectMap(pdfBytes: Uint8Array) {
  const objMap = new Map<number, string>();
  const generations = new Map<number, number>();
  let maxId = 0;
  for (const obj of parseRewriteObjects(pdfBytes)) {
    objMap.set(obj.objectNumber, decodeRawLatin1(obj.bodyBytes));
    generations.set(obj.objectNumber, obj.generationNumber);
    maxId = Math.max(maxId, obj.objectNumber);
  }
  return { objMap, generations, maxId };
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

function mergeArrayEntryInDict(dictBody: string, key: string, newRefs: readonly string[]): string {
  const inlineRe = new RegExp(`/${key}\\s*\\[([\\s\\S]*?)\\]`);
  const existing = inlineRe.exec(dictBody);
  if (existing) {
    const prev = (existing[1] ?? "").trim();
    const joined = prev ? `${prev} ${newRefs.join(" ")}` : newRefs.join(" ");
    return dictBody.replace(inlineRe, `/${key} [${joined}]`);
  }
  const closeIdx = dictBody.lastIndexOf(">>");
  if (closeIdx === -1) return `<< ${dictBody} /${key} [${newRefs.join(" ")}] >>`;
  return `${dictBody.slice(0, closeIdx)} /${key} [${newRefs.join(" ")}] ${dictBody.slice(closeIdx)}`;
}

/**
 * Updates only the target page's `/Annots` array without mutating a potentially shared
 * indirect `/Annots N 0 R` array referenced by other pages (#585).
 */
function mergePageAnnots(
  pageObjNum: number,
  pageBody: string,
  newWidgetRefs: readonly string[],
  objMap: ReadonlyMap<number, string>,
  pushObj: (objNum: number, body: string) => void,
): void {
  const indirectMatch = /\/Annots\s+(\d+)\s+\d+\s+R/.exec(pageBody);
  if (indirectMatch?.[1]) {
    const arrObjNum = Number.parseInt(indirectMatch[1], 10);
    const arrBody = objMap.get(arrObjNum) ?? "[]";
    const existingRefs = pdfReferenceStrings(arrBody);
    const inlineArr = `/Annots [${[...existingRefs, ...newWidgetRefs].join(" ")}]`;
    pushObj(pageObjNum, pageBody.replace(/\/Annots\s+\d+\s+\d+\s+R/, inlineArr));
    return;
  }
  pushObj(pageObjNum, mergeArrayEntryInDict(pageBody, "Annots", newWidgetRefs));
}

function mergeCatalogAcroForm(
  rootBody: string,
  newFieldRefs: readonly string[],
  objMap: ReadonlyMap<number, string>,
  pushObj: (objNum: number, body: string) => void,
  rootObjNum: number,
): void {
  const indirectMatch = /\/AcroForm\s+(\d+)\s+\d+\s+R/.exec(rootBody);
  if (indirectMatch?.[1]) {
    const afObjNum = Number.parseInt(indirectMatch[1], 10);
    const afBody = objMap.get(afObjNum) ?? "<< /Fields [] >>";
    let updatedAf = mergeArrayEntryInDict(afBody, "Fields", newFieldRefs);
    if (!/\/NeedAppearances\b/.test(updatedAf)) {
      updatedAf = updatedAf.replace(/>>\s*$/, " /NeedAppearances true >>");
    }
    pushObj(afObjNum, updatedAf);
    return;
  }
  const inlineRange = findBalancedDictRange(rootBody, "/AcroForm");
  if (inlineRange) {
    const inner = rootBody.slice(inlineRange.dictStart, inlineRange.dictEnd);
    let updatedAf = mergeArrayEntryInDict(inner, "Fields", newFieldRefs);
    if (!/\/NeedAppearances\b/.test(updatedAf)) {
      updatedAf = updatedAf.replace(/>>\s*$/, " /NeedAppearances true >>");
    }
    const nextRoot =
      rootBody.slice(0, inlineRange.dictStart) + updatedAf + rootBody.slice(inlineRange.dictEnd);
    pushObj(rootObjNum, nextRoot);
    return;
  }
  const closeIdx = rootBody.lastIndexOf(">>");
  const afDict = `/AcroForm << /Fields [${newFieldRefs.join(" ")}] /NeedAppearances true >>`;
  const updatedRoot =
    closeIdx === -1
      ? `<< ${rootBody} ${afDict} >>`
      : `${rootBody.slice(0, closeIdx)} ${afDict} ${rootBody.slice(closeIdx)}`;
  pushObj(rootObjNum, updatedRoot);
}

function buildIncrementalXref(
  entries: readonly { objNum: number; offset: number }[],
  generations: ReadonlyMap<number, number>,
  size: number,
  rootObjNum: number,
  prevXref: number,
  xrefOffset: number,
  extra: string,
): Uint8Array {
  const lines = ["xref"];
  for (const entry of entries) {
    const gen = String(generations.get(entry.objNum) ?? 0).padStart(5, "0");
    lines.push(`${entry.objNum} 1`, `${String(entry.offset).padStart(10, "0")} ${gen} n `);
  }
  lines.push(
    "trailer",
    `<< /Size ${size} /Root ${xrefReference(rootObjNum, generations)} /Prev ${prevXref}${extra} >>`,
    "startxref",
    String(xrefOffset),
    "%%EOF\n",
  );
  return encodeRawLatin1(lines.join("\n"));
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
    if (existingPageBody)
      mergePageAnnots(pageObjNum, existingPageBody, widgetRefs, objMap, pushObj);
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
  const idEntry = [...latin1.matchAll(/\/ID\s*(\[[^\]]*\])/g)].at(-1)?.[1] ?? null;
  const trailer = latin1.slice(Math.max(0, latin1.lastIndexOf("trailer")));
  const root = /\/Root\s+(\d+)\s+\d+\s+R/;
  const rootObjNum = Number.parseInt((root.exec(trailer) ?? root.exec(latin1))?.[1] ?? "1", 10);
  assertPdfObjectNumber(rootObjNum);
  const prevXref =
    Number.parseInt([...latin1.matchAll(/startxref\s+(\d+)/g)].at(-1)?.[1] ?? "0", 10) || 0;
  const { objMap, generations, maxId } = parseLatestObjectMap(pdfBytes);
  const info = Number(/\/Info\s+(\d+)\s+\d+\s+R/.exec(trailer)?.[1]);
  let extra = idEntry ? ` /ID ${idEntry}` : "";
  if (objMap.has(info)) extra += ` /Info ${xrefReference(info, generations)}`;
  const rootBody = objMap.get(rootObjNum);
  if (!rootBody) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot add form fields: catalog object is not directly accessible (compressed /ObjStm).",
    );
  }
  let nextObjNum = maxId + 1;
  const pageObjNums = resolveOrderedPageObjNums(rootObjNum, objMap);
  const chunks: Uint8Array[] = [pdfBytes];
  let cursor = pdfBytes.byteLength;
  const entries: Array<{ objNum: number; offset: number }> = [];
  if (pdfBytes.length > 0 && pdfBytes[pdfBytes.length - 1] !== 0x0a) {
    chunks.push(encodeRawLatin1("\n"));
    cursor += 1;
  }
  const pushObj = (objNum: number, body: string): void => {
    assertPdfObjectNumber(objNum);
    const gen = generations.get(objNum) ?? 0;
    const raw = encodeRawLatin1(`${objNum} ${gen} obj\n${body}\nendobj\n`);
    entries.push({ objNum, offset: cursor });
    chunks.push(raw);
    cursor += raw.byteLength;
  };
  const fieldRefs = appendFormWidgetsAndAnnots(
    drafts,
    pageObjNums,
    pageSizes,
    objMap,
    generations,
    () => nextObjNum++,
    pushObj,
  );
  mergeCatalogAcroForm(rootBody, fieldRefs, objMap, pushObj, rootObjNum);
  chunks.push(
    buildIncrementalXref(entries, generations, nextObjNum, rootObjNum, prevXref, cursor, extra),
  );
  return concatBytes(chunks);
}
