import { concatBytes } from "../pdf-crypto.js";
import { hasTrailerEncryptEntry, parseIndirectObjects } from "../pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../pdf-raw-latin1.js";
import type { OutlineItem } from "../types.js";

/** Shifts all outline destination page indices by `pageDelta` for document merging (#579). */
export function offsetOutlineItems(items: OutlineItem[], pageDelta: number): OutlineItem[] {
  return items.map((item) => ({
    ...item,
    pageIndex: item.pageIndex !== null ? item.pageIndex + pageDelta : null,
    children: offsetOutlineItems(item.children, pageDelta),
  }));
}

/** Remaps outline destination page indices after extracting a subset of pages (#579). */
export function remapOutlineForExtractedPages(
  items: OutlineItem[],
  extractedIndices: readonly number[],
): OutlineItem[] {
  const indexMap = new Map<number, number>();
  for (let i = 0; i < extractedIndices.length; i++) {
    const oldIdx = extractedIndices[i];
    if (oldIdx !== undefined && !indexMap.has(oldIdx)) indexMap.set(oldIdx, i);
  }
  const out: OutlineItem[] = [];
  for (const item of items) {
    const children = remapOutlineForExtractedPages(item.children, extractedIndices);
    const mappedPage = item.pageIndex !== null ? (indexMap.get(item.pageIndex) ?? null) : null;
    if (mappedPage !== null || children.length > 0) {
      out.push({ ...item, pageIndex: mappedPage, children });
    }
  }
  return out;
}

function decodeHexTitle(hex: string): string {
  const clean = hex.replace(/\s+/g, "");
  const bytes: number[] = [];
  for (let i = 0; i + 1 < clean.length; i += 2) {
    bytes.push(Number.parseInt(clean.slice(i, i + 2), 16));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    let out = "";
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      out += String.fromCharCode(((bytes[i] ?? 0) << 8) | (bytes[i + 1] ?? 0));
    }
    return out;
  }
  return decodeRawLatin1(new Uint8Array(bytes));
}

function encodeTitleOperand(title: string): string {
  let isAscii = true;
  for (let i = 0; i < title.length; i++) {
    if (title.charCodeAt(i) > 0x7f) {
      isAscii = false;
      break;
    }
  }
  if (isAscii)
    return `(${title.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)")})`;
  let hex = "FEFF";
  for (let i = 0; i < title.length; i++) {
    hex += title.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0");
  }
  return `<${hex}>`;
}

function readFieldTitle(dictText: string): string | null {
  const lit = /\/T\s*\(([^()\\]*(?:\\.[^()\\]*)*)\)/.exec(dictText);
  if (lit?.[1] !== undefined) return lit[1];
  const hex = /\/T\s*<([0-9A-Fa-f\s]*)>/.exec(dictText);
  if (hex?.[1] !== undefined) return decodeHexTitle(hex[1]);
  return null;
}

function rewriteFieldTitle(dictText: string, newTitle: string): string {
  const operand = encodeTitleOperand(newTitle);
  if (/\/T\s*\(([^()\\]*(?:\\.[^()\\]*)*)\)/.test(dictText)) {
    return dictText.replace(/\/T\s*\(([^()\\]*(?:\\.[^()\\]*)*)\)/, `/T ${operand}`);
  }
  return dictText.replace(/\/T\s*<[0-9A-Fa-f\s]*>/, `/T ${operand}`);
}

function disambiguateFieldTitles(byNum: Map<number, string>, fieldRootNums: number[]): Set<number> {
  const seen = new Map<string, number>();
  const modified = new Set<number>();
  for (const objNum of fieldRootNums) {
    const body = byNum.get(objNum);
    if (!body) continue;
    const title = readFieldTitle(body);
    if (!title) continue;
    const count = (seen.get(title) ?? 0) + 1;
    seen.set(title, count);
    if (count > 1) {
      byNum.set(objNum, rewriteFieldTitle(body, `${title}_${count}`));
      modified.add(objNum);
    }
  }
  return modified;
}

function rebuildWithUpdates(
  objects: readonly { objectNumber: number; generationNumber: number; bodyBytes: Uint8Array }[],
  byNum: ReadonlyMap<number, string>,
  modifiedNums: ReadonlySet<number>,
  rootObjNum: number,
  infoRef?: string,
): Uint8Array {
  const chunks: Uint8Array[] = [];
  const offsets = new Map<number, number>();
  let cursor = 0;
  let maxObj = 0;
  const push = (chunk: Uint8Array) => {
    chunks.push(chunk);
    cursor += chunk.length;
  };
  push(encodeRawLatin1("%PDF-1.4\n"));
  for (const obj of objects) {
    offsets.set(obj.objectNumber, cursor);
    if (obj.objectNumber > maxObj) maxObj = obj.objectNumber;
    push(encodeRawLatin1(`${obj.objectNumber} ${obj.generationNumber} obj`));
    const body = modifiedNums.has(obj.objectNumber)
      ? encodeRawLatin1(`\n${(byNum.get(obj.objectNumber) ?? "").trim()}\n`)
      : obj.bodyBytes;
    push(body);
    push(encodeRawLatin1("endobj\n"));
  }
  const xrefOffset = cursor;
  const totalSize = maxObj + 1;
  const xref = [`xref\n0 ${totalSize}\n0000000000 65535 f \n`];
  for (let n = 1; n < totalSize; n++) {
    const off = offsets.get(n);
    xref.push(
      off === undefined ? "0000000000 65535 f \n" : `${String(off).padStart(10, "0")} 00000 n \n`,
    );
  }
  const infoPart = infoRef ? `/Info ${infoRef} ` : "";
  push(encodeRawLatin1(xref.join("")));
  push(
    encodeRawLatin1(
      `trailer\n<< /Size ${totalSize} /Root ${rootObjNum} 0 R ${infoPart}>>\nstartxref\n${xrefOffset}\n%%EOF\n`,
    ),
  );
  return concatBytes(chunks);
}

function collectFieldRootNums(byNum: ReadonlyMap<number, string>): number[] {
  const roots = new Set<number>();
  for (const [objNum, body] of byNum) {
    if (!/\/Subtype\s*\/Widget\b/.test(body)) continue;
    const parentRef = /\/Parent\s+(\d+)\s+\d+\s+R/.exec(body)?.[1];
    if (parentRef) {
      let cur = Number.parseInt(parentRef, 10);
      const seen = new Set<number>([objNum]);
      while (Number.isFinite(cur) && byNum.has(cur) && !seen.has(cur)) {
        seen.add(cur);
        const nextParent = /\/Parent\s+(\d+)\s+\d+\s+R/.exec(byNum.get(cur) ?? "")?.[1];
        if (!nextParent) {
          roots.add(cur);
          break;
        }
        cur = Number.parseInt(nextParent, 10);
      }
      continue;
    }
    if (/\/FT\s*\//.test(body)) roots.add(objNum);
  }
  return [...roots].sort((a, b) => a - b);
}

function mergeMissingFieldRefs(dictBody: string, fieldRootNums: readonly number[]): string | null {
  const fieldsMatch = /\/Fields\s*\[([\s\S]*?)\]/.exec(dictBody);
  if (!fieldsMatch) {
    const closeIdx = dictBody.lastIndexOf(">>");
    if (closeIdx < 0) return null;
    const refs = fieldRootNums.map((n) => `${n} 0 R`).join(" ");
    return `${dictBody.slice(0, closeIdx)}/Fields [${refs}] ${dictBody.slice(closeIdx)}`;
  }
  const existingNums = new Set<number>();
  for (const m of (fieldsMatch[1] ?? "").matchAll(/(\d+)\s+\d+\s+R/g)) {
    existingNums.add(Number.parseInt(m[1] ?? "0", 10));
  }
  const missing = fieldRootNums.filter((n) => !existingNums.has(n));
  if (missing.length === 0) return null;
  const existingTrimmed = (fieldsMatch[1] ?? "").trim();
  const nextInner = [existingTrimmed, ...missing.map((n) => `${n} 0 R`)].filter(Boolean).join(" ");
  return (
    dictBody.slice(0, fieldsMatch.index) +
    `/Fields [${nextInner}]` +
    dictBody.slice(fieldsMatch.index + fieldsMatch[0].length)
  );
}

function applyAcroFormCatalogUpdate(
  byNum: Map<number, string>,
  modified: Set<number>,
  rootObjNum: number,
  catalogBody: string,
  fieldRootNums: readonly number[],
): void {
  const indirectAcroRef = /\/AcroForm\s+(\d+)\s+\d+\s+R/.exec(catalogBody)?.[1];
  if (indirectAcroRef) {
    const afNum = Number.parseInt(indirectAcroRef, 10);
    const afBody = byNum.get(afNum);
    const updatedAf = afBody ? mergeMissingFieldRefs(afBody, fieldRootNums) : null;
    if (updatedAf) {
      byNum.set(afNum, updatedAf);
      modified.add(afNum);
    }
    return;
  }
  const inlineMatch = /\/AcroForm\s*<</.exec(catalogBody);
  if (inlineMatch) {
    const open = catalogBody.indexOf("<<", inlineMatch.index);
    const close = catalogBody.indexOf(">>", open + 2);
    if (open >= 0 && close >= 0) {
      const updatedAf = mergeMissingFieldRefs(catalogBody.slice(open, close + 2), fieldRootNums);
      if (updatedAf) {
        byNum.set(
          rootObjNum,
          catalogBody.slice(0, open) + updatedAf + catalogBody.slice(close + 2),
        );
        modified.add(rootObjNum);
      }
    }
    return;
  }
  const refs = fieldRootNums.map((n) => `${n} 0 R`).join(" ");
  const closeIdx = catalogBody.lastIndexOf(">>");
  if (closeIdx < 0) return;
  byNum.set(
    rootObjNum,
    `${catalogBody.slice(0, closeIdx)}/AcroForm << /Fields [${refs}] /NeedAppearances true >> ${catalogBody.slice(closeIdx)}`,
  );
  modified.add(rootObjNum);
}

/**
 * Ensures merged/extracted PDFs keep `/AcroForm` with ALL field roots (including
 * radio parent dicts with inherited `/T` and `/FT`) registered and duplicate
 * ASCII or Korean UTF-16BE field names disambiguated (#579, #658).
 */
export function ensureAcroFormInPdf(pdfBytes: Uint8Array): Uint8Array {
  const fullText = decodeRawLatin1(pdfBytes);
  if (hasTrailerEncryptEntry(fullText)) return pdfBytes;
  const objects = parseIndirectObjects(pdfBytes);
  if (objects.length === 0) return pdfBytes;
  const rootMatch = /\/Root\s+(\d+)\s+0\s+R/.exec(fullText);
  if (!rootMatch?.[1]) return pdfBytes;
  const rootObjNum = Number.parseInt(rootMatch[1], 10);
  const infoMatch = /\/Info\s+(\d+\s+\d+\s+R)/.exec(fullText);

  const byNum = new Map<number, string>();
  for (const obj of objects) byNum.set(obj.objectNumber, decodeRawLatin1(obj.bodyBytes));
  const fieldRootNums = collectFieldRootNums(byNum);
  const catalogBody = byNum.get(rootObjNum);
  if (fieldRootNums.length === 0 || !catalogBody) return pdfBytes;

  const modified = disambiguateFieldTitles(byNum, fieldRootNums);
  applyAcroFormCatalogUpdate(byNum, modified, rootObjNum, catalogBody, fieldRootNums);
  return modified.size > 0
    ? rebuildWithUpdates(objects, byNum, modified, rootObjNum, infoMatch?.[1])
    : pdfBytes;
}
