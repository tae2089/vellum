import { VellumError } from "./errors.js";
import {
  aesCbcEncryptPkcs7,
  buildAes256SecurityEntries,
  deriveAes128ObjectKey,
  randomBytes,
} from "./pdf-aes-crypto.js";
import {
  bytesToHex,
  computeFileEncryptionKey,
  computeOwnerEntry,
  computePdfPermissionFlags,
  computeUserEntry,
  concatBytes,
  deriveObjectKey,
  rc4Transform,
} from "./pdf-crypto.js";
import {
  hasCompressedObjectOrXrefStream,
  hasTrailerEncryptEntry,
  parseIndirectObjects,
  splitObjectStream,
} from "./pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "./pdf-raw-latin1.js";
import type { PdfEncryptionAlgorithm, PdfEncryptionOptions } from "./types.js";

export interface PdfEncryptionResult {
  bytes: Uint8Array;
  permissionFlags: number;
  documentIdHex: string;
  encryptObjectNumber: number;
  algorithm: PdfEncryptionAlgorithm;
  warnings?: string[];
}

const ASCII_ENCODER = new TextEncoder();

function encodeLatin1(text: string): Uint8Array {
  return encodeRawLatin1(text);
}

function decodeLatin1(bytes: Uint8Array): string {
  return decodeRawLatin1(bytes);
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

type CipherFn = (key: Uint8Array, data: Uint8Array) => Uint8Array;

function encryptDictStrings(dictText: string, objKey: Uint8Array, cipher: CipherFn): string {
  let out = "";
  let i = 0;
  while (i < dictText.length) {
    const ch = dictText[i];
    if (ch === "(") {
      const end = findLiteralEnd(dictText, i + 1);
      const encrypted = cipher(objKey, unescapePdfLiteral(dictText.slice(i + 1, end - 1)));
      out += `<${bytesToHex(encrypted).toUpperCase()}>`;
      i = end;
      continue;
    }
    if (ch === "<" && dictText[i + 1] === "<") {
      out += "<<";
      i += 2;
      continue;
    }
    if (ch === ">" && dictText[i + 1] === ">") {
      out += ">>";
      i += 2;
      continue;
    }
    if (ch === "<") {
      const closeIdx = dictText.indexOf(">", i + 1);
      if (closeIdx !== -1) {
        const encrypted = cipher(objKey, parseHexToBytes(dictText.slice(i + 1, closeIdx)));
        out += `<${bytesToHex(encrypted).toUpperCase()}>`;
        i = closeIdx + 1;
        continue;
      }
    }
    out += ch;
    i++;
  }
  return out;
}

function updateStreamLength(dictText: string, newLength: number): string {
  return dictText.replace(/\/Length\s+\d+(?!\s+\d+\s+R)/, `/Length ${newLength}`);
}

function encryptObjectBody(
  bodyBytes: Uint8Array,
  objKey: Uint8Array,
  cipher: CipherFn,
  isAes: boolean,
): Uint8Array {
  const split = splitObjectStream(bodyBytes);
  if (!split) {
    return encodeLatin1(encryptDictStrings(decodeLatin1(bodyBytes), objKey, cipher));
  }
  const encryptedStream = cipher(objKey, bodyBytes.subarray(split.dataStart, split.dataEnd));
  const rawDict = decodeLatin1(bodyBytes.subarray(0, split.streamTokenStart));
  const sizedDict = isAes ? updateStreamLength(rawDict, encryptedStream.length) : rawDict;
  const headerPart = encodeLatin1(encryptDictStrings(sizedDict, objKey, cipher));
  const streamPrefix = ASCII_ENCODER.encode("stream\n");
  const streamSuffix = ASCII_ENCODER.encode("\nendstream");
  const tailPart = bodyBytes.subarray(split.endstreamEnd);
  return concatBytes([headerPart, streamPrefix, encryptedStream, streamSuffix, tailPart]);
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

interface SecurityHandlerPlan {
  pdfHeader: string;
  encryptDictBody: string;
  isAes: boolean;
  cipher: CipherFn;
  objectKey: (objNum: number, genNum: number) => Uint8Array;
}

function hasRestrictedPermissions(perms?: PdfEncryptionOptions["permissions"]): boolean {
  if (!perms) return false;
  return (
    perms.print === false ||
    perms.copy === false ||
    perms.modify !== true ||
    perms.annotate !== true
  );
}

function buildSecurityPlan(
  algorithm: PdfEncryptionAlgorithm,
  options: PdfEncryptionOptions,
  permissionFlags: number,
  documentId: Uint8Array,
): SecurityHandlerPlan {
  // When permissions are restricted and ownerPassword is empty or equals userPassword,
  // generate a random owner password so opening as user cannot bypass restrictions (#606).
  const needsDistinctOwner =
    hasRestrictedPermissions(options.permissions) &&
    (!options.ownerPassword || options.ownerPassword === options.userPassword);
  const effectiveOwnerPassword = needsDistinctOwner
    ? bytesToHex(randomBytes(16))
    : options.ownerPassword;

  if (algorithm === "aes-256") {
    const e = buildAes256SecurityEntries(
      options.userPassword,
      effectiveOwnerPassword,
      permissionFlags,
    );
    const hex = (b: Uint8Array): string => bytesToHex(b).toUpperCase();
    return {
      pdfHeader: "%PDF-2.0\n%\xE2\xE3\xCF\xD3\n",
      isAes: true,
      cipher: (k, d) => aesCbcEncryptPkcs7(k, d),
      objectKey: () => e.fileKey,
      encryptDictBody: [
        `<< /Filter /Standard /V 5 /R 6 /Length 256`,
        `/CF << /StdCF << /AuthEvent /DocOpen /CFM /AESV3 /Length 32 >> >>`,
        `/StmF /StdCF /StrF /StdCF`,
        `/O <${hex(e.ownerEntry)}> /U <${hex(e.userEntry)}>`,
        `/OE <${hex(e.ownerEncryptedKey)}> /UE <${hex(e.userEncryptedKey)}>`,
        `/Perms <${hex(e.permsEntry)}> /P ${permissionFlags} >>`,
      ].join("\n"),
    };
  }
  const ownerEntry = computeOwnerEntry(options.userPassword, effectiveOwnerPassword);
  const fileKey = computeFileEncryptionKey(
    options.userPassword,
    ownerEntry,
    permissionFlags,
    documentId,
  );
  const userEntry = computeUserEntry(fileKey, documentId);
  const hex = (b: Uint8Array): string => bytesToHex(b).toUpperCase();
  if (algorithm === "aes-128") {
    return {
      pdfHeader: "%PDF-1.7\n%\xE2\xE3\xCF\xD3\n",
      isAes: true,
      cipher: (k, d) => aesCbcEncryptPkcs7(k, d),
      objectKey: (n, g) => deriveAes128ObjectKey(fileKey, n, g),
      encryptDictBody: [
        `<< /Filter /Standard /V 4 /R 4 /Length 128`,
        `/CF << /StdCF << /AuthEvent /DocOpen /CFM /AESV2 /Length 16 >> >>`,
        `/StmF /StdCF /StrF /StdCF`,
        `/O <${hex(ownerEntry)}> /U <${hex(userEntry)}> /P ${permissionFlags} >>`,
      ].join("\n"),
    };
  }
  return {
    pdfHeader: "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n",
    isAes: false,
    cipher: rc4Transform,
    objectKey: (n, g) => deriveObjectKey(fileKey, n, g),
    encryptDictBody: [
      `<< /Filter /Standard /V 2 /R 3 /Length 128`,
      `/O <${hex(ownerEntry)}> /U <${hex(userEntry)}> /P ${permissionFlags} >>`,
    ].join("\n"),
  };
}

/**
 * Encrypts a standard PDF using RC4-128 (`V=2/R=3`), AES-128 (`V=4/R=4`), or
 * PDF 2.0 AES-256 (`V=5/R=6`) Standard Security Handler.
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
  if (hasCompressedObjectOrXrefStream(fullText)) {
    throw new VellumError(
      "UNSUPPORTED_FORMAT",
      "PDFs with compressed object streams (/ObjStm) or xref streams (/XRef) must be normalized before direct encryption.",
    );
  }
  if (hasTrailerEncryptEntry(fullText)) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot encrypt an already-encrypted PDF without decrypted bytes.",
    );
  }
  const { rootRef, infoRef } = extractTrailerRefs(fullText);
  const algorithm: PdfEncryptionAlgorithm = options.algorithm ?? "aes-256";
  const documentId =
    options.documentId && options.documentId.length === 16 ? options.documentId : randomBytes(16);
  const documentIdHex = bytesToHex(documentId).toUpperCase();
  const permissionFlags = computePdfPermissionFlags(options.permissions);
  const plan = buildSecurityPlan(algorithm, options, permissionFlags, documentId);

  const encryptObjNum = objects.reduce((max, obj) => Math.max(max, obj.objectNumber), 0) + 1;
  const chunks: Uint8Array[] = [];
  const offsets = new Map<number, number>();
  let cursor = 0;
  const pushBytes = (chunk: Uint8Array): void => {
    chunks.push(chunk);
    cursor += chunk.length;
  };

  pushBytes(encodeLatin1(plan.pdfHeader));
  for (const obj of objects) {
    offsets.set(obj.objectNumber, cursor);
    const objKey = plan.objectKey(obj.objectNumber, obj.generationNumber);
    const encryptedBody = encryptObjectBody(obj.bodyBytes, objKey, plan.cipher, plan.isAes);
    pushBytes(ASCII_ENCODER.encode(`${obj.objectNumber} ${obj.generationNumber} obj`));
    pushBytes(encryptedBody);
    pushBytes(ASCII_ENCODER.encode("endobj\n"));
  }

  offsets.set(encryptObjNum, cursor);
  pushBytes(ASCII_ENCODER.encode(`${encryptObjNum} 0 obj\n${plan.encryptDictBody}\nendobj\n`));

  const xrefOffset = cursor;
  const totalSize = encryptObjNum + 1;
  const xrefLines = [`xref\n0 ${totalSize}\n0000000000 65535 f \n`];
  for (let n = 1; n < totalSize; n++) {
    const off = offsets.get(n);
    xrefLines.push(
      off === undefined ? "0000000000 65535 f \n" : `${String(off).padStart(10, "0")} 00000 n \n`,
    );
  }
  pushBytes(ASCII_ENCODER.encode(xrefLines.join("")));
  const infoPart = infoRef ? `/Info ${infoRef} ` : "";
  pushBytes(
    ASCII_ENCODER.encode(
      `trailer\n<< /Size ${totalSize} /Root ${rootRef} ${infoPart}/Encrypt ${encryptObjNum} 0 R /ID [<${documentIdHex}> <${documentIdHex}>] >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
    ),
  );

  const warnings =
    algorithm === "rc4-128"
      ? ["RC4-128 is a legacy weak encryption algorithm; prefer AES-256."]
      : undefined;
  return {
    bytes: concatBytes(chunks),
    permissionFlags,
    documentIdHex,
    encryptObjectNumber: encryptObjNum,
    algorithm,
    ...(warnings ? { warnings } : {}),
  };
}
