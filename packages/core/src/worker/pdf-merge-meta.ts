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

function readFieldTitle(dictText: string): string | null {
  const m = /\/T\s*\(([^()\\]*(?:\\.[^()\\]*)*)\)/.exec(dictText);
  return m?.[1] ?? null;
}

function rewriteFieldTitle(dictText: string, newTitle: string): string {
  return dictText.replace(/\/T\s*\(([^()\\]*(?:\\.[^()\\]*)*)\)/, `/T (${newTitle})`);
}

function disambiguateWidgetTitles(byNum: Map<number, string>, widgetNums: number[]): Set<number> {
  const seen = new Map<string, number>();
  const modified = new Set<number>();
  for (const objNum of widgetNums) {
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

/**
 * Ensures merged/extracted PDFs keep `/AcroForm` with all widget field references
 * registered and duplicate field names disambiguated (#579).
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
  const widgetNums: number[] = [];
  for (const obj of objects) {
    const body = decodeRawLatin1(obj.bodyBytes);
    byNum.set(obj.objectNumber, body);
    if (/\/Subtype\s*\/Widget\b/.test(body) && /\/FT\s*\//.test(body)) {
      widgetNums.push(obj.objectNumber);
    }
  }
  if (widgetNums.length === 0) return pdfBytes;

  const catalogBody = byNum.get(rootObjNum);
  if (!catalogBody) return pdfBytes;
  const hasAcroForm = /\/AcroForm\b/.test(catalogBody);
  const modified = disambiguateWidgetTitles(byNum, widgetNums);
  if (hasAcroForm && modified.size === 0) return pdfBytes;

  if (!hasAcroForm) {
    const refs = widgetNums.map((n) => `${n} 0 R`).join(" ");
    const closeIdx = catalogBody.lastIndexOf(">>");
    if (closeIdx < 0) return pdfBytes;
    const patchedCatalog =
      `${catalogBody.slice(0, closeIdx)}/AcroForm << /Fields [${refs}] /NeedAppearances true >> ` +
      catalogBody.slice(closeIdx);
    byNum.set(rootObjNum, patchedCatalog);
    modified.add(rootObjNum);
  }
  return rebuildWithUpdates(objects, byNum, modified, rootObjNum, infoMatch?.[1]);
}
