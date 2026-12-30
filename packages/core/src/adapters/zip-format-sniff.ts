export type ZipDocumentKind = "docx" | "xlsx" | "pptx" | "hwpx";

const UTF8_DECODER = new TextDecoder("utf-8", { fatal: false });

export function isZipMagic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07)
  );
}

function classifyZipEntryName(raw: string): ZipDocumentKind | null {
  const name = raw.replace(/^\/+/, "").toLowerCase();
  if (name === "word/document.xml") return "docx";
  if (name === "xl/workbook.xml") return "xlsx";
  if (name === "ppt/presentation.xml") return "pptx";
  if (name === "contents/header.xml" || name === "contents/section0.xml") return "hwpx";
  return null;
}

function sniffFromCentralDirectory(bytes: Uint8Array, view: DataView): ZipDocumentKind | null {
  const minPos = Math.max(0, bytes.length - 65_557);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= minPos; i -= 1) {
    if (
      bytes[i] === 0x50 &&
      bytes[i + 1] === 0x4b &&
      bytes[i + 2] === 0x05 &&
      bytes[i + 3] === 0x06
    ) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const cdOffset = view.getUint32(eocd + 16, true);
  const cdSize = view.getUint32(eocd + 12, true);
  const cdEnd = Math.min(bytes.length, cdOffset + cdSize);
  let pos = cdOffset;
  while (pos + 46 <= cdEnd) {
    if (
      bytes[pos] !== 0x50 ||
      bytes[pos + 1] !== 0x4b ||
      bytes[pos + 2] !== 0x01 ||
      bytes[pos + 3] !== 0x02
    ) {
      break;
    }
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const nameEnd = pos + 46 + nameLen;
    if (nameEnd > bytes.length) break;
    const kind = classifyZipEntryName(UTF8_DECODER.decode(bytes.subarray(pos + 46, nameEnd)));
    if (kind) return kind;
    pos = nameEnd + extraLen + commentLen;
  }
  return null;
}

function sniffFromLocalHeaders(bytes: Uint8Array, view: DataView): ZipDocumentKind | null {
  let pos = 0;
  let steps = 0;
  while (pos + 30 <= bytes.length && steps < 256) {
    steps += 1;
    if (
      bytes[pos] !== 0x50 ||
      bytes[pos + 1] !== 0x4b ||
      bytes[pos + 2] !== 0x03 ||
      bytes[pos + 3] !== 0x04
    ) {
      break;
    }
    const flags = view.getUint16(pos + 6, true);
    const compressedSize = view.getUint32(pos + 18, true);
    const nameLen = view.getUint16(pos + 26, true);
    const extraLen = view.getUint16(pos + 28, true);
    const nameEnd = pos + 30 + nameLen;
    if (nameEnd > bytes.length) break;
    const kind = classifyZipEntryName(UTF8_DECODER.decode(bytes.subarray(pos + 30, nameEnd)));
    if (kind) return kind;
    if (compressedSize === 0 && (flags & 0x08) !== 0) break;
    pos = nameEnd + extraLen + compressedSize;
  }
  return null;
}

/**
 * Identifies OOXML/HWPX container kind from ZIP entry names without decompression
 * or relying on file extensions (PKWARE APPNOTE §4.3.7 / §4.3.12).
 */
export function sniffZipDocumentKind(bytes: Uint8Array): ZipDocumentKind | null {
  if (!isZipMagic(bytes)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return sniffFromCentralDirectory(bytes, view) ?? sniffFromLocalHeaders(bytes, view);
}

/**
 * Detects HML (HWPML XML) documents from the first bytes without relying on `.hml`.
 */
export function isHmlXmlMagic(bytes: Uint8Array): boolean {
  if (bytes.length < 6) return false;
  let start = 0;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) start = 3;
  const head = UTF8_DECODER.decode(bytes.subarray(start, Math.min(bytes.length, start + 512)));
  let i = 0;
  while (i < head.length) {
    while (i < head.length && /\s/.test(head[i] ?? "")) i += 1;
    if (head.startsWith("<?", i)) {
      const end = head.indexOf("?>", i + 2);
      if (end < 0) return false;
      i = end + 2;
      continue;
    }
    if (head.startsWith("<!--", i)) {
      const end = head.indexOf("-->", i + 4);
      if (end < 0) return false;
      i = end + 3;
      continue;
    }
    break;
  }
  return /^<HWPML(?=[\s>/])/i.test(head.slice(i));
}
