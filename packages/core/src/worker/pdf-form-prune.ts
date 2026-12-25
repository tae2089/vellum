import { concatBytes } from "../pdf-crypto.js";
import { hasTrailerEncryptEntry, parseIndirectObjects } from "../pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../pdf-raw-latin1.js";
import { resolveOrderedPages } from "../searchable-pdf-writer.js";

function parseRefs(raw: string): number[] {
  return [...raw.matchAll(/(\d+)\s+\d+\s+R/g)].map((m) => Number.parseInt(m[1] ?? "0", 10));
}

function readRefArrayEntry(
  dictBody: string,
  key: string,
  byNum: ReadonlyMap<number, string>,
): { refs: number[]; targetObjNum: number | null; inlineMatch: RegExpExecArray | null } | null {
  const inlineRe = new RegExp(`\\/${key}\\s*\\[([\\s\\S]*?)\\]`);
  const inlineMatch = inlineRe.exec(dictBody);
  if (inlineMatch?.[1] !== undefined) {
    return { refs: parseRefs(inlineMatch[1]), targetObjNum: null, inlineMatch };
  }
  const indRe = new RegExp(`\\/${key}\\s+(\\d+)\\s+\\d+\\s+R`);
  const indMatch = indRe.exec(dictBody)?.[1];
  if (indMatch) {
    const targetObjNum = Number.parseInt(indMatch, 10);
    const arrBody = byNum.get(targetObjNum) ?? "";
    const bracket = /\[([\s\S]*?)\]/.exec(arrBody)?.[1] ?? arrBody;
    return { refs: parseRefs(bracket), targetObjNum, inlineMatch: null };
  }
  return null;
}

function collectLiveAnnots(rootObjNum: number, byNum: ReadonlyMap<number, string>): Set<number> {
  const live = new Set<number>();
  const pages = resolveOrderedPages(rootObjNum, byNum);
  for (const page of pages) {
    const entry = readRefArrayEntry(page.dictBody, "Annots", byNum);
    if (entry) {
      for (const n of entry.refs) live.add(n);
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

function updateArrayObj(
  ownerObjNum: number,
  ownerBody: string,
  key: string,
  entry: NonNullable<ReturnType<typeof readRefArrayEntry>>,
  keptRefs: readonly number[],
  byNum: Map<number, string>,
  modified: Set<number>,
): void {
  const nextInner = keptRefs.map((k) => `${k} 0 R`).join(" ");
  if (entry.targetObjNum !== null) {
    byNum.set(entry.targetObjNum, `[${nextInner}]`);
    modified.add(entry.targetObjNum);
  } else if (entry.inlineMatch) {
    const m = entry.inlineMatch;
    byNum.set(
      ownerObjNum,
      ownerBody.slice(0, m.index) +
        `/${key} [${nextInner}]` +
        ownerBody.slice(m.index + m[0].length),
    );
    modified.add(ownerObjNum);
  }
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
  const kidsEntry = readRefArrayEntry(body, "Kids", byNum);
  if (!kidsEntry) {
    // Keep non-visual / calculation fields that have no /Subtype /Widget binding (#703).
    if (!/\/Subtype\s*\/Widget\b/.test(body)) return true;
    if (liveAnnots.has(fieldNum)) return true;
    removed.add(fieldNum);
    return false;
  }
  const keptKids = kidsEntry.refs.filter((k) =>
    pruneFieldNode(k, liveAnnots, byNum, modified, removed),
  );
  if (keptKids.length === 0) {
    if (kidsEntry.refs.length === 0 && !/\/Subtype\s*\/Widget\b/.test(body)) return true;
    removed.add(fieldNum);
    return false;
  }
  if (keptKids.length !== kidsEntry.refs.length) {
    updateArrayObj(fieldNum, body, "Kids", kidsEntry, keptKids, byNum, modified);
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
  const fieldsEntry = readRefArrayEntry(afBody, "Fields", byNum);
  if (!fieldsEntry) return;
  const keptFields = fieldsEntry.refs.filter((f) =>
    pruneFieldNode(f, liveAnnots, byNum, modified, removed),
  );
  if (keptFields.length === fieldsEntry.refs.length) return;
  updateArrayObj(afTargetNum, afBody, "Fields", fieldsEntry, keptFields, byNum, modified);
}

/**
 * Removes orphaned AcroForm fields and dead widget objects (and their `/V` values)
 * that belonged solely to deleted pages, while dereferencing indirect `/Kids`/`/Fields`/`/Annots`
 * and preserving non-visual calculation fields (#659, #703).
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
