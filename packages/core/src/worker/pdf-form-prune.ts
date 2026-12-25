import { concatBytes } from "../pdf-crypto.js";
import { hasTrailerEncryptEntry, parseIndirectObjects } from "../pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../pdf-raw-latin1.js";
import { resolveOrderedPages } from "../searchable-pdf-writer.js";

function parseRefs(raw: string): number[] {
  return [...raw.matchAll(/(\d+)\s+\d+\s+R/g)].map((m) => Number.parseInt(m[1] ?? "0", 10));
}

function collectLiveAnnots(rootObjNum: number, byNum: ReadonlyMap<number, string>): Set<number> {
  const live = new Set<number>();
  const pages = resolveOrderedPages(rootObjNum, byNum);
  for (const page of pages) {
    const inlineMatch = /\/Annots\s*\[([\s\S]*?)\]/.exec(page.dictBody);
    if (inlineMatch?.[1]) {
      for (const n of parseRefs(inlineMatch[1])) live.add(n);
      continue;
    }
    const indMatch = /\/Annots\s+(\d+)\s+\d+\s+R/.exec(page.dictBody)?.[1];
    if (indMatch) {
      const arrBody = byNum.get(Number.parseInt(indMatch, 10)) ?? "";
      for (const n of parseRefs(arrBody)) live.add(n);
    }
  }
  return live;
}

function rebuildPdfWithoutObjects(
  objects: readonly { objectNumber: number; generationNumber: number; bodyBytes: Uint8Array }[],
  byNum: ReadonlyMap<number, string>,
  modified: ReadonlySet<number>,
  removed: ReadonlySet<number>,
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
    if (removed.has(obj.objectNumber)) continue;
    offsets.set(obj.objectNumber, cursor);
    if (obj.objectNumber > maxObj) maxObj = obj.objectNumber;
    push(encodeRawLatin1(`${obj.objectNumber} ${obj.generationNumber} obj`));
    const body = modified.has(obj.objectNumber)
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

function pruneFieldNode(
  fieldNum: number,
  liveAnnots: ReadonlySet<number>,
  byNum: Map<number, string>,
  modified: Set<number>,
  removed: Set<number>,
): boolean {
  const body = byNum.get(fieldNum);
  if (!body) return false;
  const kidsMatch = /\/Kids\s*\[([\s\S]*?)\]/.exec(body);
  if (!kidsMatch?.[1]) {
    if (liveAnnots.has(fieldNum)) return true;
    removed.add(fieldNum);
    return false;
  }
  const kids = parseRefs(kidsMatch[1]);
  const keptKids = kids.filter((k) => pruneFieldNode(k, liveAnnots, byNum, modified, removed));
  if (keptKids.length === 0) {
    removed.add(fieldNum);
    return false;
  }
  if (keptKids.length !== kids.length) {
    const nextInner = keptKids.map((k) => `${k} 0 R`).join(" ");
    byNum.set(
      fieldNum,
      body.slice(0, kidsMatch.index) +
        `/Kids [${nextInner}]` +
        body.slice(kidsMatch.index + kidsMatch[0].length),
    );
    modified.add(fieldNum);
  }
  return true;
}

function markOrphanWidgets(
  byNum: ReadonlyMap<number, string>,
  liveAnnots: ReadonlySet<number>,
  removed: Set<number>,
): void {
  for (const [objNum, body] of byNum) {
    if (removed.has(objNum) || liveAnnots.has(objNum)) continue;
    if (/\/Subtype\s*\/Widget\b/.test(body)) removed.add(objNum);
  }
}

function pruneAcroFormFieldsList(
  afTargetNum: number,
  afBody: string,
  liveAnnots: ReadonlySet<number>,
  byNum: Map<number, string>,
  modified: Set<number>,
  removed: Set<number>,
): void {
  const fieldsMatch = /\/Fields\s*\[([\s\S]*?)\]/.exec(afBody);
  if (!fieldsMatch?.[1]) return;
  const fields = parseRefs(fieldsMatch[1]);
  const keptFields = fields.filter((f) => pruneFieldNode(f, liveAnnots, byNum, modified, removed));
  if (keptFields.length === fields.length) return;
  const nextInner = keptFields.map((f) => `${f} 0 R`).join(" ");
  byNum.set(
    afTargetNum,
    afBody.slice(0, fieldsMatch.index) +
      `/Fields [${nextInner}]` +
      afBody.slice(fieldsMatch.index + fieldsMatch[0].length),
  );
  modified.add(afTargetNum);
}

/**
 * Removes orphaned AcroForm fields and dead widget objects (and their `/V` values)
 * that belonged solely to deleted pages, while preserving fields still attached
 * to surviving pages (#659).
 */
export function pruneOrphanAcroFormFields(pdfBytes: Uint8Array): Uint8Array {
  const fullText = decodeRawLatin1(pdfBytes);
  if (hasTrailerEncryptEntry(fullText) || !/\/AcroForm\b/.test(fullText)) return pdfBytes;
  const objects = parseIndirectObjects(pdfBytes);
  const rootMatch = /\/Root\s+(\d+)\s+0\s+R/.exec(fullText);
  if (objects.length === 0 || !rootMatch?.[1]) return pdfBytes;
  const rootObjNum = Number.parseInt(rootMatch[1], 10);
  const infoMatch = /\/Info\s+(\d+\s+\d+\s+R)/.exec(fullText);

  const byNum = new Map<number, string>();
  for (const obj of objects) byNum.set(obj.objectNumber, decodeRawLatin1(obj.bodyBytes));
  const catalogBody = byNum.get(rootObjNum);
  if (!catalogBody) return pdfBytes;

  const liveAnnots = collectLiveAnnots(rootObjNum, byNum);
  const modified = new Set<number>();
  const removed = new Set<number>();
  const afInd = /\/AcroForm\s+(\d+)\s+\d+\s+R/.exec(catalogBody)?.[1];
  const afTargetNum = afInd ? Number.parseInt(afInd, 10) : rootObjNum;
  const afBody = byNum.get(afTargetNum);
  if (!afBody) return pdfBytes;

  pruneAcroFormFieldsList(afTargetNum, afBody, liveAnnots, byNum, modified, removed);
  markOrphanWidgets(byNum, liveAnnots, removed);

  if (removed.size === 0 && modified.size === 0) return pdfBytes;
  return rebuildPdfWithoutObjects(objects, byNum, modified, removed, rootObjNum, infoMatch?.[1]);
}
