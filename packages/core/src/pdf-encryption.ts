import { VellumError } from "./errors.js";
import {
  bytesToHex,
  computeFileEncryptionKey,
  computeOwnerEntry,
  computePdfPermissionFlags,
  computeUserEntry,
  concatBytes,
  deriveObjectKey,
  md5Bytes,
  rc4Transform,
} from "./pdf-crypto.js";
import type { PdfEncryptionOptions } from "./types.js";

export interface PdfEncryptionResult {
  bytes: Uint8Array;
  permissionFlags: number;
  documentIdHex: string;
  encryptObjectNumber: number;
}

interface ParsedIndirectObject {
  objectNumber: number;
  generationNumber: number;
  bodyBytes: Uint8Array;
}

const ASCII_ENCODER = new TextEncoder();

function encodeLatin1(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    out[i] = text.charCodeAt(i) & 0xff;
  }
  return out;
}

function decodeLatin1(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += String.fromCharCode(bytes[i] ?? 0);
  }
  return out;
}

function parseHexToBytes(hex: string): Uint8Array {
  const cleaned = hex.replace(/\s+/g, "");
  const padded = cleaned.length % 2 === 1 ? `${cleaned}0` : cleaned;
  const out = new Uint8Array(padded.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(padded.slice(i * 2, i * 2 + 2), 16) || 0;
  }
  return out;
}

const SIMPLE_ESCAPES: Record<string, number> = {
  n: 0x0a,
  r: 0x0d,
  t: 0x09,
  b: 0x08,
  f: 0x0c,
};

function isOctalDigit(ch: string | undefined): boolean {
  return ch !== undefined && ch >= "0" && ch <= "7";
}

function readEscapeByte(raw: string, start: number): { byte: number; nextIndex: number } {
  const ch = raw[start] ?? "";
  const mapped = SIMPLE_ESCAPES[ch];
  if (mapped !== undefined) {
    return { byte: mapped, nextIndex: start };
  }
  if (!isOctalDigit(ch)) {
    return { byte: ch.charCodeAt(0) & 0xff, nextIndex: start };
  }
  let oct = ch;
  let cursor = start;
  while (oct.length < 3 && isOctalDigit(raw[cursor + 1])) {
    cursor++;
    oct += raw[cursor] ?? "";
  }
  return { byte: Number.parseInt(oct, 8) & 0xff, nextIndex: cursor };
}

function unescapePdfLiteral(raw: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] !== "\\") {
      bytes.push(raw.charCodeAt(i) & 0xff);
      continue;
    }
    if (i + 1 >= raw.length) {
      break;
    }
    const decoded = readEscapeByte(raw, i + 1);
    bytes.push(decoded.byte);
    i = decoded.nextIndex;
  }
  return new Uint8Array(bytes);
}

function findLiteralEnd(text: string, startAfterOpen: number): number {
  let depth = 1;
  let j = startAfterOpen;
  while (j < text.length && depth > 0) {
    const ch = text[j];
    if (ch === "\\") {
      j += 2;
      continue;
    }
    depth += ch === "(" ? 1 : ch === ")" ? -1 : 0;
    j++;
  }
  return j;
}

function encryptDictStrings(dictText: string, objKey: Uint8Array): string {
  let out = "";
  let i = 0;
  while (i < dictText.length) {
    const ch = dictText[i];
    if (ch === "(") {
      const end = findLiteralEnd(dictText, i + 1);
      const encrypted = rc4Transform(objKey, unescapePdfLiteral(dictText.slice(i + 1, end - 1)));
      out += `<${bytesToHex(encrypted).toUpperCase()}>`;
      i = end;
      continue;
    }
    const closeIdx = ch === "<" && dictText[i + 1] !== "<" ? dictText.indexOf(">", i + 1) : -1;
    if (closeIdx !== -1) {
      const encrypted = rc4Transform(objKey, parseHexToBytes(dictText.slice(i + 1, closeIdx)));
      out += `<${bytesToHex(encrypted).toUpperCase()}>`;
      i = closeIdx + 1;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function findBytesIndex(haystack: Uint8Array, needle: Uint8Array, fromIndex = 0): number {
  const limit = haystack.length - needle.length;
  for (let i = fromIndex; i <= limit; i++) {
    let match = true;
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) {
        match = false;
        break;
      }
    }
    if (match) {
      return i;
    }
  }
  return -1;
}

function encryptObjectBody(bodyBytes: Uint8Array, objKey: Uint8Array): Uint8Array {
  const streamToken = ASCII_ENCODER.encode("stream");
  const endstreamToken = ASCII_ENCODER.encode("endstream");
  const streamIdx = findBytesIndex(bodyBytes, streamToken);
  if (streamIdx === -1) {
    return encodeLatin1(encryptDictStrings(decodeLatin1(bodyBytes), objKey));
  }

  let dataStart = streamIdx + streamToken.length;
  if (bodyBytes[dataStart] === 0x0d && bodyBytes[dataStart + 1] === 0x0a) {
    dataStart += 2;
  } else if (bodyBytes[dataStart] === 0x0a || bodyBytes[dataStart] === 0x0d) {
    dataStart += 1;
  }

  const endIdx = findBytesIndex(bodyBytes, endstreamToken, dataStart);
  if (endIdx === -1) {
    return encodeLatin1(encryptDictStrings(decodeLatin1(bodyBytes), objKey));
  }

  let dataEnd = endIdx;
  if (dataEnd > dataStart && bodyBytes[dataEnd - 1] === 0x0a) {
    dataEnd--;
    if (dataEnd > dataStart && bodyBytes[dataEnd - 1] === 0x0d) {
      dataEnd--;
    }
  }

  const headerPart = encodeLatin1(
    encryptDictStrings(decodeLatin1(bodyBytes.subarray(0, streamIdx)), objKey),
  );
  const encryptedStream = rc4Transform(objKey, bodyBytes.subarray(dataStart, dataEnd));
  const streamPrefix = ASCII_ENCODER.encode("stream\n");
  const streamSuffix = ASCII_ENCODER.encode("\nendstream");
  const tailPart = bodyBytes.subarray(endIdx + endstreamToken.length);
  return concatBytes([headerPart, streamPrefix, encryptedStream, streamSuffix, tailPart]);
}

function parseIndirectObjects(pdfBytes: Uint8Array): ParsedIndirectObject[] {
  const text = decodeLatin1(pdfBytes);
  const objects = new Map<number, ParsedIndirectObject>();
  const objRegex = /(\d+)\s+(\d+)\s+obj\b/g;
  const endobjToken = ASCII_ENCODER.encode("endobj");

  for (let match = objRegex.exec(text); match !== null; match = objRegex.exec(text)) {
    const objectNumber = Number.parseInt(match[1] ?? "0", 10);
    const generationNumber = Number.parseInt(match[2] ?? "0", 10);
    const bodyStart = match.index + match[0].length;
    const endObjIdx = findBytesIndex(pdfBytes, endobjToken, bodyStart);
    if (endObjIdx === -1) {
      continue;
    }
    const bodyBytes = pdfBytes.subarray(bodyStart, endObjIdx);
    objects.set(objectNumber, { objectNumber, generationNumber, bodyBytes });
    objRegex.lastIndex = endObjIdx + endobjToken.length;
  }

  return Array.from(objects.values()).sort((a, b) => a.objectNumber - b.objectNumber);
}

function extractTrailerRefs(text: string): { rootRef: string; infoRef: string | null } {
  const rootMatches = [...text.matchAll(/\/Root\s+(\d+\s+\d+\s+R)/g)];
  const lastRoot = rootMatches[rootMatches.length - 1];
  if (!lastRoot?.[1]) {
    throw new VellumError(
      "RENDER_FAILED",
      "Unable to locate /Root reference in PDF trailer for encryption.",
    );
  }
  const infoMatches = [...text.matchAll(/\/Info\s+(\d+\s+\d+\s+R)/g)];
  const lastInfo = infoMatches[infoMatches.length - 1];
  return { rootRef: lastRoot[1], infoRef: lastInfo?.[1] ?? null };
}

/**
 * Encrypts a standard PDF document using PDF 1.7 Standard Security Handler (V=2, R=3, RC4-128).
 * Produces a valid encrypted PDF with `/Encrypt`, `/ID`, `/P`, `/O`, `/U` entries that
 * PDFium WASM opens as password-protected (`INVALID_PASSWORD` until `userPassword` is supplied).
 */
export function encryptPdfBytes(
  pdfBytes: Uint8Array,
  options: PdfEncryptionOptions,
): PdfEncryptionResult {
  if (pdfBytes.length < 8 || decodeLatin1(pdfBytes.subarray(0, 5)) !== "%PDF-") {
    throw new VellumError(
      "UNSUPPORTED_FORMAT",
      "Input bytes do not start with a valid %PDF- header.",
    );
  }

  const objects = parseIndirectObjects(pdfBytes);
  if (objects.length === 0) {
    throw new VellumError("UNSUPPORTED_FORMAT", "No indirect PDF objects found to encrypt.");
  }

  const fullText = decodeLatin1(pdfBytes);
  const { rootRef, infoRef } = extractTrailerRefs(fullText);

  const documentId =
    options.documentId && options.documentId.length === 16
      ? options.documentId
      : md5Bytes(
          concatBytes([
            pdfBytes.subarray(0, Math.min(pdfBytes.length, 256)),
            ASCII_ENCODER.encode(options.userPassword),
          ]),
        );
  const documentIdHex = bytesToHex(documentId).toUpperCase();

  const permissionFlags = computePdfPermissionFlags(options.permissions);
  const ownerEntry = computeOwnerEntry(options.userPassword, options.ownerPassword);
  const fileKey = computeFileEncryptionKey(
    options.userPassword,
    ownerEntry,
    permissionFlags,
    documentId,
  );
  const userEntry = computeUserEntry(fileKey, documentId);

  const maxObjNum = objects.reduce((max, obj) => Math.max(max, obj.objectNumber), 0);
  const encryptObjNum = maxObjNum + 1;

  const chunks: Uint8Array[] = [];
  const offsets = new Map<number, number>();
  let cursor = 0;

  const pushBytes = (chunk: Uint8Array): void => {
    chunks.push(chunk);
    cursor += chunk.length;
  };

  pushBytes(encodeLatin1("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n"));

  for (const obj of objects) {
    offsets.set(obj.objectNumber, cursor);
    const objKey = deriveObjectKey(fileKey, obj.objectNumber, obj.generationNumber);
    const encryptedBody = encryptObjectBody(obj.bodyBytes, objKey);
    pushBytes(ASCII_ENCODER.encode(`${obj.objectNumber} ${obj.generationNumber} obj`));
    pushBytes(encryptedBody);
    pushBytes(ASCII_ENCODER.encode("endobj\n"));
  }

  offsets.set(encryptObjNum, cursor);
  const encryptDict = [
    `${encryptObjNum} 0 obj`,
    `<< /Filter /Standard /V 2 /R 3 /Length 128`,
    `/O <${bytesToHex(ownerEntry).toUpperCase()}>`,
    `/U <${bytesToHex(userEntry).toUpperCase()}>`,
    `/P ${permissionFlags} >>`,
    "endobj\n",
  ].join("\n");
  pushBytes(ASCII_ENCODER.encode(encryptDict));

  const xrefOffset = cursor;
  const totalSize = encryptObjNum + 1;
  const xrefLines = [`xref\n0 ${totalSize}\n0000000000 65535 f \n`];
  for (let n = 1; n < totalSize; n++) {
    const off = offsets.get(n);
    if (off === undefined) {
      xrefLines.push("0000000000 65535 f \n");
    } else {
      xrefLines.push(`${String(off).padStart(10, "0")} 00000 n \n`);
    }
  }
  pushBytes(ASCII_ENCODER.encode(xrefLines.join("")));

  const infoPart = infoRef ? `/Info ${infoRef} ` : "";
  const trailer = [
    "trailer",
    `<< /Size ${totalSize} /Root ${rootRef} ${infoPart}/Encrypt ${encryptObjNum} 0 R /ID [<${documentIdHex}> <${documentIdHex}>] >>`,
    "startxref",
    String(xrefOffset),
    "%%EOF\n",
  ].join("\n");
  pushBytes(ASCII_ENCODER.encode(trailer));

  return {
    bytes: concatBytes(chunks),
    permissionFlags,
    documentIdHex,
    encryptObjectNumber: encryptObjNum,
  };
}
