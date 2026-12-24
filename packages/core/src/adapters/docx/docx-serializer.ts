import { listZipEntries, readZipEntryBytes } from "../office-zip.js";

const utf8Encoder = new TextEncoder();

export interface DocxParagraphEdit {
  index: number;
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  align?: "left" | "center" | "right";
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

/** Extracts plain text for each `<w:p>` paragraph in `word/document.xml`. */
export function extractDocxParagraphTexts(documentXml: string): string[] {
  const results: string[] = [];
  const pRegex = /<w:p(?:\s[^>]*)?>([\s\S]*?)<\/w:p>/g;
  let match = pRegex.exec(documentXml);
  while (match !== null) {
    const inner = match[1] ?? "";
    const textParts: string[] = [];
    const tRegex = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g;
    let tMatch = tRegex.exec(inner);
    while (tMatch !== null) {
      textParts.push(decodeXml(tMatch[1] ?? ""));
      tMatch = tRegex.exec(inner);
    }
    results.push(textParts.join(""));
    match = pRegex.exec(documentXml);
  }
  return results;
}

function buildRunXml(edit: DocxParagraphEdit): string {
  const props: string[] = [];
  if (edit.bold) props.push("<w:b/>");
  if (edit.italic) props.push("<w:i/>");
  const rPr = props.length > 0 ? `<w:rPr>${props.join("")}</w:rPr>` : "";
  const spaceAttr = /^\s|\s$/.test(edit.text) ? ' xml:space="preserve"' : "";
  return `<w:r>${rPr}<w:t${spaceAttr}>${escapeXml(edit.text)}</w:t></w:r>`;
}

/** Applies paragraph edits to `word/document.xml` while preserving `<w:pPr>` and untouched paragraphs. */
export function applyDocxParagraphEdits(documentXml: string, edits: DocxParagraphEdit[]): string {
  const editMap = new Map<number, DocxParagraphEdit>();
  for (const edit of edits) {
    editMap.set(edit.index, edit);
  }
  let pIndex = 0;
  return documentXml.replace(/<w:p(\s[^>]*)?>([\s\S]*?)<\/w:p>/g, (full, attrs, inner) => {
    const edit = editMap.get(pIndex);
    pIndex += 1;
    if (!edit) return full;
    const pPrMatch = /<w:pPr(?:\s[^>]*)?>[\s\S]*?<\/w:pPr>/.exec(inner ?? "");
    const pPr = pPrMatch ? pPrMatch[0] : "";
    const openAttrs = attrs ?? "";
    return `<w:p${openAttrs}>${pPr}${buildRunXml(edit)}</w:p>`;
  });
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
