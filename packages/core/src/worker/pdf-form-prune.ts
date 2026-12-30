import { VellumError } from "../errors.js";
import { formatClassicXref, xrefReference } from "../pdf-classic-xref.js";
import { concatBytes } from "../pdf-crypto.js";
import { isPdfEncryptedOrUnknown, parseIndirectObjects } from "../pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../pdf-raw-latin1.js";
import { pdfReferenceNumbers } from "../pdf-reference-scan.js";
import { resolveLatestPdfTrailer } from "../pdf-trailer-resolve.js";
import { MAX_PDF_TREE_DEPTH } from "../pdf-traversal.js";
import { resolveOrderedPages } from "../searchable-pdf-writer.js";

export const MAX_FORM_PRUNE_DEPTH = MAX_PDF_TREE_DEPTH;
export const MAX_FORM_PRUNE_ITERATIONS = 10_000;

export interface FormPruneLimits {
  maxDepth?: number;
  maxIterations?: number;
}

interface PruneContext {
  liveAnnots: ReadonlySet<number>;
  byNum: Map<number, string>;
  modified: Set<number>;
  removed: Set<number>;
  state: Map<number, "visiting" | boolean>;
  iterations: number;
  maxDepth: number;
  maxIterations: number;
}

function readRefArrayEntry(
  dictBody: string,
  key: string,
  byNum: ReadonlyMap<number, string>,
): { refs: number[]; targetObjNum: number | null; inlineMatch: RegExpExecArray | null } | null {
  const inlineRe = new RegExp(`\\/${key}\\s*\\[([\\s\\S]*?)\\]`);
  const inlineMatch = inlineRe.exec(dictBody);
  if (inlineMatch?.[1] !== undefined) {
    return { refs: pdfReferenceNumbers(inlineMatch[1]), targetObjNum: null, inlineMatch };
  }
  const indRe = new RegExp(`\\/${key}\\s+(\\d+)\\s+\\d+\\s+R`);
  const indMatch = indRe.exec(dictBody)?.[1];
  if (indMatch) {
    const targetObjNum = Number.parseInt(indMatch, 10);
    const arrBody = byNum.get(targetObjNum) ?? "";
    const bracket = /\[([\s\S]*?)\]/.exec(arrBody)?.[1] ?? arrBody;
    return { refs: pdfReferenceNumbers(bracket), targetObjNum, inlineMatch: null };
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
  const generations = new Map<number, number>();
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
    generations.set(obj.objectNumber, obj.generationNumber);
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
  const rootRef = xrefReference(rootObjNum, generations);
  const infoPart = infoRef ? `/Info ${infoRef} ` : "";
  push(encodeRawLatin1(formatClassicXref(offsets, generations)));
  push(
    encodeRawLatin1(
      `trailer\n<< /Size ${totalSize} /Root ${rootRef} ${infoPart}>>\nstartxref\n${xrefOffset}\n%%EOF\n`,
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

function pruneFieldNode(fieldNum: number, ctx: PruneContext, depth: number): boolean {
  const prev = ctx.state.get(fieldNum);
  if (prev === "visiting") {
    throw new VellumError(
      "PDF_STRUCTURE_LIMIT_EXCEEDED",
      `Cycle detected while pruning AcroForm field object ${fieldNum}.`,
      { details: { fieldNum, kind: "cycle" } },
    );
  }
  if (prev !== undefined) return prev;
  ctx.iterations += 1;
  if (ctx.iterations > ctx.maxIterations) {
    throw new VellumError(
      "PDF_STRUCTURE_LIMIT_EXCEEDED",
      `AcroForm field pruning exceeded iteration limit (${ctx.maxIterations}).`,
      { details: { limit: ctx.maxIterations, kind: "iterations" } },
    );
  }
  if (depth > ctx.maxDepth) {
    throw new VellumError(
      "PDF_STRUCTURE_LIMIT_EXCEEDED",
      `AcroForm field pruning exceeded depth limit (${ctx.maxDepth}).`,
      { details: { limit: ctx.maxDepth, kind: "depth" } },
    );
  }
  ctx.state.set(fieldNum, "visiting");
  const body = ctx.byNum.get(fieldNum);
  if (!body) {
    ctx.state.set(fieldNum, false);
    return false;
  }
  const kidsEntry = readRefArrayEntry(body, "Kids", ctx.byNum);
  if (!kidsEntry) {
    // Keep non-visual / calculation fields that have no /Subtype /Widget binding (#703).
    const keep = !/\/Subtype\s*\/Widget\b/.test(body) || ctx.liveAnnots.has(fieldNum);
    if (!keep) ctx.removed.add(fieldNum);
    ctx.state.set(fieldNum, keep);
    return keep;
  }
  const keptKids = kidsEntry.refs.filter((k) => pruneFieldNode(k, ctx, depth + 1));
  if (keptKids.length === 0) {
    const keep = kidsEntry.refs.length === 0 && !/\/Subtype\s*\/Widget\b/.test(body);
    if (!keep) ctx.removed.add(fieldNum);
    ctx.state.set(fieldNum, keep);
    return keep;
  }
  if (keptKids.length !== kidsEntry.refs.length) {
    updateArrayObj(fieldNum, body, "Kids", kidsEntry, keptKids, ctx.byNum, ctx.modified);
  }
  ctx.state.set(fieldNum, true);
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

function pruneAcroFormFieldsList(afTargetNum: number, afBody: string, ctx: PruneContext): void {
  const fieldsEntry = readRefArrayEntry(afBody, "Fields", ctx.byNum);
  if (!fieldsEntry) return;
  const keptFields = fieldsEntry.refs.filter((f) => pruneFieldNode(f, ctx, 1));
  if (keptFields.length === fieldsEntry.refs.length) return;
  updateArrayObj(afTargetNum, afBody, "Fields", fieldsEntry, keptFields, ctx.byNum, ctx.modified);
}

/**
 * Removes orphaned AcroForm fields and dead widget objects (and their `/V` values)
 * that belonged solely to deleted pages, while dereferencing indirect `/Kids`/`/Fields`/`/Annots`,
 * preserving non-visual calculation fields (#659, #703), and guarding against cycles,
 * deep nesting, and excessive traversal (#1343).
 */
export function pruneOrphanAcroFormFields(
  pdfBytes: Uint8Array,
  limits: FormPruneLimits = {},
): Uint8Array {
  const fullText = decodeRawLatin1(pdfBytes);
  if (isPdfEncryptedOrUnknown(pdfBytes) || !/\/AcroForm\b/.test(fullText)) return pdfBytes;
  const trailer = resolveLatestPdfTrailer(pdfBytes);
  const objects = parseIndirectObjects(pdfBytes);
  if (objects.length === 0 || !trailer?.rootObjNum) return pdfBytes;
  const rootObjNum = trailer.rootObjNum;
  const infoMatch = trailer.infoRef ? [trailer.infoRef, trailer.infoRef] : null;

  const byNum = new Map<number, string>();
  for (const obj of objects) byNum.set(obj.objectNumber, decodeRawLatin1(obj.bodyBytes));
  const catalogBody = byNum.get(rootObjNum);
  if (!catalogBody) return pdfBytes;

  const liveAnnots = collectLiveAnnots(rootObjNum, byNum);
  const ctx: PruneContext = {
    liveAnnots,
    byNum,
    modified: new Set<number>(),
    removed: new Set<number>(),
    state: new Map<number, "visiting" | boolean>(),
    iterations: 0,
    maxDepth: limits.maxDepth ?? MAX_FORM_PRUNE_DEPTH,
    maxIterations: limits.maxIterations ?? MAX_FORM_PRUNE_ITERATIONS,
  };
  const afInd = /\/AcroForm\s+(\d+)\s+\d+\s+R/.exec(catalogBody)?.[1];
  const afTargetNum = afInd ? Number.parseInt(afInd, 10) : rootObjNum;
  const afBody = byNum.get(afTargetNum);
  if (!afBody) return pdfBytes;

  pruneAcroFormFieldsList(afTargetNum, afBody, ctx);
  markOrphanWidgets(byNum, liveAnnots, ctx.removed);

  if (ctx.removed.size === 0 && ctx.modified.size === 0) return pdfBytes;
  return rebuildPdfWithoutObjects(
    objects,
    byNum,
    ctx.modified,
    ctx.removed,
    rootObjNum,
    infoMatch?.[1],
  );
}
