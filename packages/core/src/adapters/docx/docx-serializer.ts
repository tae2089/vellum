import { createZipReadBudget, listZipEntries, readZipEntryBytes } from "../office-zip.js";
import {
  applyStylePatchPreservingMarkup,
  patchParagraphTextInPlace,
} from "./docx-paragraph-edit.js";
import {
  computeTableCellKeepSet,
  extractEmbeddedVisualBlocks,
  findBalancedTagRange,
  findTopLevelTagRanges,
} from "./docx-paragraph-scan.js";
import { applyParagraphSpacing } from "./docx-paragraph-spacing.js";
import { decodeXml, encodeTextWithTabsAndBreaks } from "./docx-xml-utils.js";

const utf8Encoder = new TextEncoder();

export interface DocxParagraphEdit {
  index: number;
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  align?: "left" | "center" | "right";
  spacingBeforePt?: number;
  spacingAfterPt?: number;
  action?: "update" | "add" | "delete";
  unchanged?: boolean;
}

export interface StoredZipFile {
  name: string;
  data: Uint8Array;
}

/** Standard IEEE 802.3 CRC-32 checksum used by ZIP headers. */
export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i] ?? 0;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Extracts plain text (including `<w:tab/>`, `<w:br/>`, numeric refs) for each top-level `<w:p>` (#925, #938). */
export function extractDocxParagraphTexts(documentXml: string): string[] {
  return findTopLevelTagRanges(documentXml, "w:p").map((range) =>
    range.selfClosing
      ? ""
      : extractParagraphPlainText(documentXml.slice(range.openEnd, range.closeStart)),
  );
}

function extractParagraphPlainText(inner: string): string {
  const skipRanges = [
    ...findTopLevelTagRanges(inner, "w:pPr"),
    ...findTopLevelTagRanges(inner, "w:tabs"),
    ...findTopLevelTagRanges(inner, "w:pict"),
    ...findTopLevelTagRanges(inner, "w:drawing"),
  ];
  const parts: string[] = [];
  const re = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\b[^>]*\/>|<w:br\b[^>]*\/>/g;
  let m = re.exec(inner);
  while (m !== null) {
    if (!skipRanges.some((r) => m !== null && m.index >= r.start && m.index < r.end)) {
      if (m[0].startsWith("<w:tab")) parts.push("\t");
      else if (m[0].startsWith("<w:br")) parts.push("\n");
      else parts.push(decodeXml(m[1] ?? ""));
    }
    m = re.exec(inner);
  }
  return parts.join("");
}

function buildRunXml(edit: DocxParagraphEdit): string {
  const props: string[] = [];
  if (edit.bold) props.push("<w:b/>");
  if (edit.italic) props.push("<w:i/>");
  if (edit.underline) props.push('<w:u w:val="single"/>');
  const rPr = props.length > 0 ? `<w:rPr>${props.join("")}</w:rPr>` : "";
  return `<w:r>${rPr}${encodeTextWithTabsAndBreaks(edit.text)}</w:r>`;
}

function replaceTopLevelJcInPPr(
  pPrInner: string,
  jcTag: string,
): { next: string; replaced: boolean } {
  const parts: string[] = [];
  let cursor = 0;
  let replaced = false;
  while (cursor < pPrInner.length) {
    const jc = findBalancedTagRange(pPrInner, "w:jc", cursor);
    const chg = findBalancedTagRange(pPrInner, "w:pPrChange", cursor);
    if (chg && (!jc || chg.start < jc.start)) {
      parts.push(pPrInner.slice(cursor, chg.end));
      cursor = chg.end;
      continue;
    }
    if (!jc) {
      parts.push(pPrInner.slice(cursor));
      break;
    }
    parts.push(pPrInner.slice(cursor, jc.start));
    if (!replaced) {
      parts.push(jcTag);
      replaced = true;
    }
    cursor = jc.end;
  }
  return { next: parts.join(""), replaced };
}

function applyParagraphAlign(pPr: string, align?: "left" | "center" | "right"): string {
  if (!align) return pPr;
  const jcTag = `<w:jc w:val="${align}"/>`;
  if (!pPr) return `<w:pPr>${jcTag}</w:pPr>`;
  const selfClose = /^<w:pPr(\b[^>]*)?\/>$/.exec(pPr);
  if (selfClose) {
    return `<w:pPr${selfClose[1] ?? ""}>${jcTag}</w:pPr>`;
  }
  const openMatch = /^<w:pPr(\b[^>]*)>/.exec(pPr);
  const closeIdx = pPr.lastIndexOf("</w:pPr>");
  if (!openMatch || closeIdx < openMatch[0].length) return pPr;
  const inner = pPr.slice(openMatch[0].length, closeIdx);
  const { next, replaced } = replaceTopLevelJcInPPr(inner, jcTag);
  return `${openMatch[0]}${replaced ? next : `${next}${jcTag}`}</w:pPr>`;
}

function hasStyleEdit(edit: DocxParagraphEdit): boolean {
  return (
    edit.bold !== undefined ||
    edit.italic !== undefined ||
    edit.underline !== undefined ||
    edit.align !== undefined ||
    edit.spacingBeforePt !== undefined ||
    edit.spacingAfterPt !== undefined
  );
}

function rewriteParagraphMatch(
  full: string,
  edit: DocxParagraphEdit | undefined,
  attrs: string,
  inner: string | undefined,
  keepNonEmptyCell: boolean,
): string {
  if (!edit || edit.unchanged) return full;
  const pPrRange = inner !== undefined ? findBalancedTagRange(inner, "w:pPr") : null;
  const rawPPr = pPrRange && inner !== undefined ? inner.slice(pPrRange.start, pPrRange.end) : "";
  if (edit.action === "delete") {
    return /<w:sectPr\b/.test(rawPPr) || keepNonEmptyCell ? `<w:p${attrs}>${rawPPr}</w:p>` : "";
  }
  const currentText = inner !== undefined ? extractParagraphPlainText(inner) : "";
  if (edit.text === currentText && !hasStyleEdit(edit)) return full;
  const pPr = applyParagraphSpacing(
    applyParagraphAlign(rawPPr, edit.align),
    edit.spacingBeforePt,
    edit.spacingAfterPt,
  );
  const bodyAfterPPr =
    inner === undefined
      ? ""
      : pPrRange
        ? `${inner.slice(0, pPrRange.start)}${inner.slice(pPrRange.end)}`
        : inner;

  // Same-text style/align edits keep tracked changes, links, bookmarks, footnotes, and run fonts (#925, #937).
  if (edit.text === currentText) {
    const styled = applyStylePatchPreservingMarkup(bodyAfterPPr, edit);
    return `<w:p${attrs}>${pPr}${styled}</w:p>`;
  }

  // Span-diff text edit patches only affected `<w:t>`/`<w:tab/>`/`<w:br/>` nodes (#925).
  const patched = patchParagraphTextInPlace(bodyAfterPPr, currentText, edit.text);
  if (patched !== null) {
    const styled = applyStylePatchPreservingMarkup(patched, edit);
    return `<w:p${attrs}>${pPr}${styled}</w:p>`;
  }

  const preservedVisuals = inner !== undefined ? extractEmbeddedVisualBlocks(inner).join("") : "";
  return `<w:p${attrs}>${pPr}${buildRunXml(edit)}${preservedVisuals}</w:p>`;
}

function partitionParagraphEdits(edits: DocxParagraphEdit[]) {
  const editMap = new Map<number, DocxParagraphEdit>();
  const deleteIndices = new Set<number>();
  const added: DocxParagraphEdit[] = [];
  for (const edit of edits) {
    if (edit.action === "add") {
      added.push(edit);
    } else {
      editMap.set(edit.index, edit);
      if (edit.action === "delete") deleteIndices.add(edit.index);
    }
  }
  return { editMap, deleteIndices, added };
}

function insertAddedParagraphs(replaced: string, addedXml: string): string {
  const bodyRange = findBalancedTagRange(replaced, "w:body");
  if (bodyRange && !bodyRange.selfClosing) {
    const bodyInner = replaced.slice(bodyRange.openEnd, bodyRange.closeStart);
    const topSectPrs = findTopLevelTagRanges(bodyInner, "w:sectPr");
    const lastSect = topSectPrs.at(-1);
    const insertAt = lastSect ? bodyRange.openEnd + lastSect.start : bodyRange.closeStart;
    return `${replaced.slice(0, insertAt)}${addedXml}${replaced.slice(insertAt)}`;
  }
  const bodyClose = replaced.lastIndexOf("</w:body>");
  return bodyClose !== -1
    ? `${replaced.slice(0, bodyClose)}${addedXml}${replaced.slice(bodyClose)}`
    : `${replaced}${addedXml}`;
}

/**
 * Applies paragraph updates, additions, and deletions to `word/document.xml` using balanced
 * `<w:p>` / `<w:pPr>` / `<w:sectPr>` / nested `<w:tc>` scanning (#482, #925, #930, #937, #939).
 */
export function applyDocxParagraphEdits(documentXml: string, edits: DocxParagraphEdit[]): string {
  const { editMap, deleteIndices, added } = partitionParagraphEdits(edits);
  const paragraphs = findTopLevelTagRanges(documentXml, "w:p");
  const keepCellSet = computeTableCellKeepSet(documentXml, paragraphs, deleteIndices);
  const parts: string[] = [];
  let cursor = 0;
  for (let i = 0; i < paragraphs.length; i++) {
    const range = paragraphs[i];
    if (!range) continue;
    parts.push(documentXml.slice(cursor, range.start));
    const full = documentXml.slice(range.start, range.end);
    const inner = range.selfClosing
      ? undefined
      : documentXml.slice(range.openEnd, range.closeStart);
    parts.push(rewriteParagraphMatch(full, editMap.get(i), range.attrs, inner, keepCellSet.has(i)));
    cursor = range.end;
  }
  parts.push(documentXml.slice(cursor));
  const replaced = parts.join("");

  for (const [idx, edit] of editMap) {
    if (idx >= paragraphs.length && edit.action !== "delete" && !edit.unchanged) added.push(edit);
  }
  if (added.length === 0) return replaced;
  const addedXml = added
    .map((e) => {
      const pPr = applyParagraphSpacing(
        applyParagraphAlign("", e.align),
        e.spacingBeforePt,
        e.spacingAfterPt,
      );
      return `<w:p>${pPr}${buildRunXml(e)}</w:p>`;
    })
    .join("");
  return insertAddedParagraphs(replaced, addedXml);
}

function concatUint8(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((acc, p) => acc + p.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

/** Builds a valid uncompressed (Stored) ZIP archive with accurate CRC-32 and central directory. */
export function buildStoredZip(files: StoredZipFile[]): Uint8Array {
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let localOffset = 0;

  for (const file of files) {
    const nameBytes = utf8Encoder.encode(file.name);
    const checksum = crc32(file.data);
    const size = file.data.byteLength;

    const lfh = new Uint8Array(30 + nameBytes.byteLength);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, 0, true); // Stored
    lv.setUint32(14, checksum, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.byteLength, true);
    lfh.set(nameBytes, 30);

    const cd = new Uint8Array(46 + nameBytes.byteLength);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(16, checksum, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.byteLength, true);
    cv.setUint32(42, localOffset, true);
    cd.set(nameBytes, 46);

    localParts.push(lfh, file.data);
    cdParts.push(cd);
    localOffset += lfh.byteLength + size;
  }

  const cdBytes = concatUint8(cdParts);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, cdBytes.byteLength, true);
  ev.setUint32(16, localOffset, true);

  return concatUint8([...localParts, cdBytes, eocd]);
}

/**
 * Updates `word/document.xml` in an existing DOCX archive with `edits` while preserving
 * all other OOXML entries and returning a valid repackaged `.docx` binary.
 */
export async function repackageDocxZip(
  originalDocxBytes: Uint8Array,
  edits: DocxParagraphEdit[],
): Promise<Uint8Array> {
  const entries = listZipEntries(originalDocxBytes);
  const budget = createZipReadBudget();
  const decoder = new TextDecoder("utf-8");
  const rebuilt: StoredZipFile[] = [];

  for (const entry of entries) {
    const raw = await readZipEntryBytes(originalDocxBytes, entry, { budget });
    if (entry.name === "word/document.xml") {
      const updatedXml = applyDocxParagraphEdits(decoder.decode(raw), edits);
      rebuilt.push({ name: entry.name, data: utf8Encoder.encode(updatedXml) });
    } else {
      rebuilt.push({ name: entry.name, data: raw });
    }
  }

  return buildStoredZip(rebuilt);
}
