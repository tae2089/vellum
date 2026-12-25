import { VellumError } from "./errors.js";
import type { FormFieldDraft } from "./form-builder.js";
import { encodePdfUnicodeString, findBalancedDictRange } from "./pdf-dict-strip.js";
import { parseIndirectObjects } from "./pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "./pdf-raw-latin1.js";

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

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

function parseLatestObjectMap(pdfBytes: Uint8Array): Map<number, string> {
  const map = new Map<number, string>();
  for (const obj of parseIndirectObjects(pdfBytes)) {
    map.set(obj.objectNumber, decodeRawLatin1(obj.bodyBytes));
  }
  return map;
}

function parseRefList(raw: string): number[] {
  return [...raw.matchAll(/(\d+)\s+\d+\s+R/g)]
    .map((m) => Number.parseInt(m[1] ?? "0", 10))
    .filter((n) => n > 0);
}

function walkPageTree(
  objNum: number,
  objMap: ReadonlyMap<number, string>,
  out: number[],
  visited: Set<number>,
): void {
  if (visited.has(objNum)) return;
  visited.add(objNum);
  const body = objMap.get(objNum);
  if (!body) return;
  if (/\/Type\s*\/Pages\b/.test(body)) {
    const kidsMatch = /\/Kids\s*\[([\s\S]*?)\]/.exec(body);
    if (!kidsMatch?.[1]) return;
    for (const child of parseRefList(kidsMatch[1])) {
      walkPageTree(child, objMap, out, visited);
    }
    return;
  }
  if (/\/Type\s*\/Page\b(?!s)/.test(body)) {
    out.push(objNum);
  }
}

function resolveOrderedPageObjNums(
  rootObjNum: number,
  objMap: ReadonlyMap<number, string>,
): number[] {
  const out: number[] = [];
  const rootBody = objMap.get(rootObjNum) ?? "";
  const pagesRef = /\/Pages\s+(\d+)\s+\d+\s+R/.exec(rootBody)?.[1];
  if (pagesRef) {
    walkPageTree(Number.parseInt(pagesRef, 10), objMap, out, new Set());
  }
  if (out.length > 0) return out;
  for (const [objNum, body] of objMap) {
    if (/\/Type\s*\/Page\b(?!s)/.test(body)) out.push(objNum);
  }
  return out;
}

function parseCropBoxOrigin(
  pageObjNum: number,
  objMap: ReadonlyMap<number, string>,
): { x0: number; y0: number } {
  const visited = new Set<number>();
  let cur: number | null = pageObjNum;
  // Walk /Parent chain to inherit /CropBox or /MediaBox origin (#473).
  while (cur !== null && !visited.has(cur)) {
    visited.add(cur);
    const body: string = objMap.get(cur) ?? "";
    const match =
      /\/CropBox\s*\[\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s*\]/.exec(body) ??
      /\/MediaBox\s*\[\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s*\]/.exec(body);
    if (match) {
      const x0 = Number.parseFloat(match[1] ?? "0");
      const y0 = Number.parseFloat(match[2] ?? "0");
      return { x0: Number.isFinite(x0) ? x0 : 0, y0: Number.isFinite(y0) ? y0 : 0 };
    }
    const parentRef: string | undefined = /\/Parent\s+(\d+)\s+\d+\s+R/.exec(body)?.[1];
    cur = parentRef ? Number.parseInt(parentRef, 10) : null;
  }
  return { x0: 0, y0: 0 };
}

function buildWidgetDict(
  draft: FormFieldDraft,
  pageObjNum: number,
  pageWidth: number,
  pageHeight: number,
  origin: { x0: number; y0: number },
): string {
  const x1 = Number((origin.x0 + draft.rect.left * pageWidth).toFixed(2));
  const y2 = Number((origin.y0 + (1 - draft.rect.top) * pageHeight).toFixed(2));
  const x2 = Number((origin.x0 + (draft.rect.left + draft.rect.width) * pageWidth).toFixed(2));
  const y1 = Number((origin.y0 + (1 - draft.rect.top - draft.rect.height) * pageHeight).toFixed(2));
  const parts = [
    "/Type /Annot",
    "/Subtype /Widget",
    `/FT ${fieldTypeToken(draft.type)}`,
    `/T ${encodePdfUnicodeString(draft.name)}`,
    `/Rect [${x1} ${y1} ${x2} ${y2}]`,
    `/P ${pageObjNum} 0 R`,
    "/F 4",
    `/Ff ${fieldFlags(draft)}`,
  ];
  if (draft.defaultValue !== undefined && draft.defaultValue !== "") {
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
    const updatedArr = arrBody.replace(/\]/, ` ${newWidgetRefs.join(" ")} ]`);
    pushObj(arrObjNum, updatedArr);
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

function findMaxObjectNumber(objMap: ReadonlyMap<number, string>, rootObjNum: number): number {
  let maxObj = rootObjNum;
  for (const k of objMap.keys()) if (k > maxObj) maxObj = k;
  return maxObj;
}

function buildIncrementalXref(
  entries: readonly { objNum: number; offset: number }[],
  size: number,
  rootObjNum: number,
  prevXref: number,
  xrefOffset: number,
): Uint8Array {
  const lines = ["xref"];
  for (const entry of entries) {
    lines.push(`${entry.objNum} 1`, `${String(entry.offset).padStart(10, "0")} 00000 n `);
  }
  lines.push(
    "trailer",
    `<< /Size ${size} /Root ${rootObjNum} 0 R /Prev ${prevXref} >>`,
    "startxref",
    String(xrefOffset),
    "%%EOF\n",
  );
  return encodeRawLatin1(lines.join("\n"));
}

function appendFormWidgetsAndAnnots(
  drafts: readonly FormFieldDraft[],
  pageObjNums: readonly number[],
  pageSizes: readonly { width: number; height: number }[],
  objMap: ReadonlyMap<number, string>,
  allocObjNum: () => number,
  pushObj: (objNum: number, body: string) => void,
): string[] {
  const fieldRefs: string[] = [];
  const annotsByPage = new Map<number, string[]>();
  for (const draft of drafts) {
    const pageObjNum = pageObjNums[draft.pageIndex] ?? pageObjNums[0];
    if (pageObjNum === undefined || !objMap.has(pageObjNum)) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Cannot locate page ${draft.pageIndex + 1} to add form field.`,
      );
    }
    const size = pageSizes[draft.pageIndex] ?? { width: 612, height: 792 };
    const origin = parseCropBoxOrigin(pageObjNum, objMap);
    const widgetObjNum = allocObjNum();
    pushObj(widgetObjNum, buildWidgetDict(draft, pageObjNum, size.width, size.height, origin));
    const ref = `${widgetObjNum} 0 R`;
    fieldRefs.push(ref);
    const list = annotsByPage.get(pageObjNum) ?? [];
    list.push(ref);
    annotsByPage.set(pageObjNum, list);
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
 * preserving existing pages, `/Contents`, `/Resources`, `/Annots`, `/Outlines`, raw bytes, and `/AcroForm` fields (#387, #466, #470, #473, #474).
 */
export function appendAcroFormFieldsToPdf(
  pdfBytes: Uint8Array,
  drafts: readonly FormFieldDraft[],
  pageSizes: readonly { width: number; height: number }[],
): Uint8Array {
  if (drafts.length === 0) return pdfBytes;
  const latin1 = decodeRawLatin1(pdfBytes);
  const rootObjNum = Number.parseInt(/\/Root\s+(\d+)\s+\d+\s+R/.exec(latin1)?.[1] ?? "1", 10) || 1;
  const prevXref =
    Number.parseInt([...latin1.matchAll(/startxref\s+(\d+)/g)].at(-1)?.[1] ?? "0", 10) || 0;
  const objMap = parseLatestObjectMap(pdfBytes);
  const rootBody = objMap.get(rootObjNum);
  if (!rootBody) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot add form fields: catalog object is not directly accessible (compressed /ObjStm).",
    );
  }
  let nextObjNum = findMaxObjectNumber(objMap, rootObjNum) + 1;
  const pageObjNums = resolveOrderedPageObjNums(rootObjNum, objMap);
  if (pageObjNums.length === 0) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot add form fields: target page is not directly accessible (compressed /ObjStm).",
    );
  }
  const chunks: Uint8Array[] = [pdfBytes];
  let cursor = pdfBytes.byteLength;
  const entries: Array<{ objNum: number; offset: number }> = [];
  if (pdfBytes.length > 0 && pdfBytes[pdfBytes.length - 1] !== 0x0a) {
    chunks.push(encodeRawLatin1("\n"));
    cursor += 1;
  }
  const pushObj = (objNum: number, body: string): void => {
    const raw = encodeRawLatin1(`${objNum} 0 obj\n${body}\nendobj\n`);
    entries.push({ objNum, offset: cursor });
    chunks.push(raw);
    cursor += raw.byteLength;
  };
  const fieldRefs = appendFormWidgetsAndAnnots(
    drafts,
    pageObjNums,
    pageSizes,
    objMap,
    () => nextObjNum++,
    pushObj,
  );
  mergeCatalogAcroForm(rootBody, fieldRefs, objMap, pushObj, rootObjNum);
  chunks.push(buildIncrementalXref(entries, nextObjNum, rootObjNum, prevXref, cursor));
  return concatBytes(chunks);
}
