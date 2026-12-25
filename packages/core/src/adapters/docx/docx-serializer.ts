import { listZipEntries, readZipEntryBytes } from "../office-zip.js";

const utf8Encoder = new TextEncoder();

export interface DocxParagraphEdit {
  index: number;
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  align?: "left" | "center" | "right";
  action?: "update" | "add" | "delete";
  unchanged?: boolean;
}

export interface StoredZipFile {
  name: string;
  data: Uint8Array;
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function decodeXml(value: string): string {
  return value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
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

const DOCX_PARAGRAPH_REGEX = /<w:p(\s[^>]*?)?\/>|<w:p(\s[^>]*)?>([\s\S]*?)<\/w:p>/g;

function extractParagraphPlainText(inner: string): string {
  const textParts: string[] = [];
  const tRegex = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g;
  let tMatch = tRegex.exec(inner);
  while (tMatch !== null) {
    textParts.push(decodeXml(tMatch[1] ?? ""));
    tMatch = tRegex.exec(inner);
  }
  return textParts.join("");
}

/** Extracts plain text for each `<w:p>` paragraph (including self-closing empty ones) in `word/document.xml`. */
export function extractDocxParagraphTexts(documentXml: string): string[] {
  const results: string[] = [];
  const pRegex = new RegExp(DOCX_PARAGRAPH_REGEX.source, "g");
  let match = pRegex.exec(documentXml);
  while (match !== null) {
    results.push(match[3] !== undefined ? extractParagraphPlainText(match[3]) : "");
    match = pRegex.exec(documentXml);
  }
  return results;
}

function buildRunXml(edit: DocxParagraphEdit): string {
  const props: string[] = [];
  if (edit.bold) props.push("<w:b/>");
  if (edit.italic) props.push("<w:i/>");
  if (edit.underline) props.push('<w:u w:val="single"/>');
  const rPr = props.length > 0 ? `<w:rPr>${props.join("")}</w:rPr>` : "";
  const spaceAttr = /^\s|\s$/.test(edit.text) ? ' xml:space="preserve"' : "";
  return `<w:r>${rPr}<w:t${spaceAttr}>${escapeXml(edit.text)}</w:t></w:r>`;
}

function applyParagraphAlign(pPr: string, align?: "left" | "center" | "right"): string {
  if (!align) return pPr;
  const jcTag = `<w:jc w:val="${align}"/>`;
  if (!pPr) return `<w:pPr>${jcTag}</w:pPr>`;
  if (/<w:jc\b[^>]*\/>/.test(pPr)) {
    return pPr.replace(/<w:jc\b[^>]*\/>/, jcTag);
  }
  return pPr.replace(/<\/w:pPr>$/, `${jcTag}</w:pPr>`);
}

function hasStyleEdit(edit: DocxParagraphEdit): boolean {
  return (
    edit.bold !== undefined ||
    edit.italic !== undefined ||
    edit.underline !== undefined ||
    edit.align !== undefined
  );
}

function rewriteParagraphMatch(
  full: string,
  edit: DocxParagraphEdit | undefined,
  selfAttrs: string | undefined,
  openAttrs: string | undefined,
  inner: string | undefined,
): string {
  if (!edit || edit.unchanged) return full;
  if (edit.action === "delete") return "";
  const currentText = inner !== undefined ? extractParagraphPlainText(inner) : "";
  if (edit.text === currentText && !hasStyleEdit(edit)) return full;
  const pPrMatch = inner ? /<w:pPr(?:\s[^>]*)?>[\s\S]*?<\/w:pPr>/.exec(inner) : null;
  const pPr = applyParagraphAlign(pPrMatch ? pPrMatch[0] : "", edit.align);
  const attrs = selfAttrs ?? openAttrs ?? "";
  // Align-only edit preserves existing hyperlinks, drawings, breaks, and inline formatting (#462).
  const isAlignOnly =
    edit.text === currentText &&
    edit.align !== undefined &&
    edit.bold === undefined &&
    edit.italic === undefined &&
    edit.underline === undefined;
  if (isAlignOnly) {
    if (inner === undefined) return `<w:p${attrs}>${pPr}</w:p>`;
    const nextInner = pPrMatch
      ? inner.replace(/<w:pPr(?:\s[^>]*)?>[\s\S]*?<\/w:pPr>/, pPr)
      : `${pPr}${inner}`;
    return `<w:p${attrs}>${nextInner}</w:p>`;
  }
  return `<w:p${attrs}>${pPr}${buildRunXml(edit)}</w:p>`;
}

/**
 * Applies paragraph updates, additions, and deletions to `word/document.xml` while preserving
 * self-closing empty paragraphs (`#408`), untouched rich XML (`#374`), and paragraph properties (`#376`).
 */
export function applyDocxParagraphEdits(documentXml: string, edits: DocxParagraphEdit[]): string {
  const editMap = new Map<number, DocxParagraphEdit>();
  const added: DocxParagraphEdit[] = [];
  for (const edit of edits) {
    if (edit.action === "add") added.push(edit);
    else editMap.set(edit.index, edit);
  }

  let pIndex = 0;
  const replaced = documentXml.replace(
    new RegExp(DOCX_PARAGRAPH_REGEX.source, "g"),
    (
      full,
      selfAttrs: string | undefined,
      openAttrs: string | undefined,
      inner: string | undefined,
    ) => rewriteParagraphMatch(full, editMap.get(pIndex++), selfAttrs, openAttrs, inner),
  );

  for (const [idx, edit] of editMap) {
    if (idx >= pIndex && edit.action !== "delete" && !edit.unchanged) added.push(edit);
  }
  if (added.length === 0) return replaced;
  const addedXml = added
    .map((e) => `<w:p>${applyParagraphAlign("", e.align)}${buildRunXml(e)}</w:p>`)
    .join("");
  const sectIdx = replaced.lastIndexOf("<w:sectPr");
  if (sectIdx !== -1) {
    return `${replaced.slice(0, sectIdx)}${addedXml}${replaced.slice(sectIdx)}`;
  }
  const bodyClose = replaced.lastIndexOf("</w:body>");
  return bodyClose !== -1
    ? `${replaced.slice(0, bodyClose)}${addedXml}${replaced.slice(bodyClose)}`
    : `${replaced}${addedXml}`;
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
  const decoder = new TextDecoder("utf-8");
  const rebuilt: StoredZipFile[] = [];

  for (const entry of entries) {
    const raw = await readZipEntryBytes(originalDocxBytes, entry);
    if (entry.name === "word/document.xml") {
      const updatedXml = applyDocxParagraphEdits(decoder.decode(raw), edits);
      rebuilt.push({ name: entry.name, data: utf8Encoder.encode(updatedXml) });
    } else {
      rebuilt.push({ name: entry.name, data: raw });
    }
  }

  return buildStoredZip(rebuilt);
}
