import { VellumError } from "./errors.js";
import {
  aesCbcEncryptPkcs7,
  buildAes256SecurityEntries,
  deriveAes128ObjectKey,
  randomBytes,
} from "./pdf-aes-crypto.js";
import {
  assertPdfObjectNumber,
  formatClassicXref,
  parseRewriteObjects,
} from "./pdf-classic-xref.js";
import {
  bytesToHex,
  computeFileEncryptionKey,
  computeOwnerEntry,
  computeUserEntry,
  concatBytes,
  deriveObjectKey,
  hasAnyRestrictedPermissionFlag,
  rc4Transform,
  resolvePdfPermissionFlags,
  zeroizeBytes,
} from "./pdf-crypto.js";
import {
  applyIndirectLengthUpdates,
  type EncryptedStreamRecord,
  type IndirectLengthUpdate,
  parseStreamLengthSpec,
  replaceDirectStreamLength,
  resolveIndirectLengthObject,
  verifyEncryptedStreamLengths,
} from "./pdf-encryption-length.js";
import { type CipherFn, encryptDictStrings } from "./pdf-encryption-strings.js";
import {
  detectPdfEncryptionState,
  hasCompressedObjectOrXrefStream,
  type ParsedIndirectObject,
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

interface StreamEncryptionContext {
  objectsById: ReadonlyMap<number, ParsedIndirectObject>;
  claimedIndirectLengths: Map<number, number>;
  indirectLengthUpdates: Map<number, IndirectLengthUpdate>;
  encryptedStreams: EncryptedStreamRecord[];
}

function encryptObjectBody(
  objectNumber: number,
  bodyBytes: Uint8Array,
  objKey: Uint8Array,
  cipher: CipherFn,
  ctx: StreamEncryptionContext,
): Uint8Array {
  const initialSplit = splitObjectStream(bodyBytes);
  if (!initialSplit) {
    return encodeLatin1(encryptDictStrings(decodeLatin1(bodyBytes), objKey, cipher));
  }
  const initialDict = decodeLatin1(bodyBytes.subarray(0, initialSplit.dictEnd));
  const lengthSpec = parseStreamLengthSpec(initialDict);

  let split = initialSplit;
  if (lengthSpec.kind === "indirect") {
    const ownerStream = ctx.claimedIndirectLengths.get(lengthSpec.objectNumber);
    if (ownerStream !== undefined && ownerStream !== objectNumber) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Ambiguous shared indirect /Length object ${lengthSpec.objectNumber} referenced by streams ${ownerStream} and ${objectNumber}.`,
      );
    }
    const { value: recordedLen } = resolveIndirectLengthObject(
      lengthSpec.objectNumber,
      lengthSpec.generationNumber,
      ctx.objectsById,
    );
    const exactSplit = splitObjectStream(bodyBytes, recordedLen);
    if (!exactSplit) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Stream object ${objectNumber} does not match indirect /Length ${lengthSpec.objectNumber} ${lengthSpec.generationNumber} R (${recordedLen} bytes).`,
      );
    }
    split = exactSplit;
    ctx.claimedIndirectLengths.set(lengthSpec.objectNumber, objectNumber);
  }

  const encryptedStream = cipher(objKey, bodyBytes.subarray(split.dataStart, split.dataEnd));
  const rawDict = decodeLatin1(bodyBytes.subarray(0, split.streamTokenStart));
  const sizedDict =
    lengthSpec.kind === "direct"
      ? replaceDirectStreamLength(rawDict, encryptedStream.length)
      : rawDict;
  if (lengthSpec.kind === "indirect") {
    ctx.indirectLengthUpdates.set(lengthSpec.objectNumber, {
      objectNumber: lengthSpec.objectNumber,
      generationNumber: lengthSpec.generationNumber,
      value: encryptedStream.length,
    });
  }
  ctx.encryptedStreams.push({ objectNumber, expectedLength: encryptedStream.length });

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
  cipher: CipherFn;
  objectKey: (objNum: number, genNum: number) => Uint8Array;
  dispose: () => void;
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
    ((options.rawPermissionFlags !== undefined &&
      hasAnyRestrictedPermissionFlag(permissionFlags)) ||
      hasRestrictedPermissions(options.permissions)) &&
    (!options.ownerPassword || options.ownerPassword === options.userPassword);
  let ownerRand: Uint8Array | undefined;
  let effectiveOwnerPassword = options.ownerPassword;
  if (needsDistinctOwner) {
    ownerRand = randomBytes(16);
    effectiveOwnerPassword = bytesToHex(ownerRand);
    zeroizeBytes(ownerRand);
  }

  if (algorithm === "aes-256") {
    const e = buildAes256SecurityEntries(
      options.userPassword,
      effectiveOwnerPassword,
      permissionFlags,
    );
    const hex = (b: Uint8Array): string => bytesToHex(b).toUpperCase();
    const encryptDictBody = [
      `<< /Filter /Standard /V 5 /R 6 /Length 256`,
      `/CF << /StdCF << /AuthEvent /DocOpen /CFM /AESV3 /Length 32 >> >>`,
      `/StmF /StdCF /StrF /StdCF`,
      `/O <${hex(e.ownerEntry)}> /U <${hex(e.userEntry)}>`,
      `/OE <${hex(e.ownerEncryptedKey)}> /UE <${hex(e.userEncryptedKey)}>`,
      `/Perms <${hex(e.permsEntry)}> /P ${permissionFlags} >>`,
    ].join("\n");
    zeroizeBytes(e.ownerEntry);
    zeroizeBytes(e.userEntry);
    zeroizeBytes(e.ownerEncryptedKey);
    zeroizeBytes(e.userEncryptedKey);
    zeroizeBytes(e.permsEntry);
    return {
      pdfHeader: "%PDF-2.0\n%\xE2\xE3\xCF\xD3\n",
      cipher: (k, d) => aesCbcEncryptPkcs7(k, d),
      objectKey: () => new Uint8Array(e.fileKey),
      dispose: () => zeroizeBytes(e.fileKey),
      encryptDictBody,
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
  const ownerHex = hex(ownerEntry);
  const userHex = hex(userEntry);
  zeroizeBytes(ownerEntry);
  zeroizeBytes(userEntry);
  if (algorithm === "aes-128") {
    return {
      pdfHeader: "%PDF-1.7\n%\xE2\xE3\xCF\xD3\n",
      cipher: (k, d) => aesCbcEncryptPkcs7(k, d),
      objectKey: (n, g) => deriveAes128ObjectKey(fileKey, n, g),
      dispose: () => zeroizeBytes(fileKey),
      encryptDictBody: [
        `<< /Filter /Standard /V 4 /R 4 /Length 128`,
        `/CF << /StdCF << /AuthEvent /DocOpen /CFM /AESV2 /Length 16 >> >>`,
        `/StmF /StdCF /StrF /StdCF`,
        `/O <${ownerHex}> /U <${userHex}> /P ${permissionFlags} >>`,
      ].join("\n"),
    };
  }
  return {
    pdfHeader: "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n",
    cipher: rc4Transform,
    objectKey: (n, g) => deriveObjectKey(fileKey, n, g),
    dispose: () => zeroizeBytes(fileKey),
    encryptDictBody: [
      `<< /Filter /Standard /V 2 /R 3 /Length 128`,
      `/O <${ownerHex}> /U <${userHex}> /P ${permissionFlags} >>`,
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
  const objects = parseRewriteObjects(pdfBytes);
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
  const encryptionState = detectPdfEncryptionState(pdfBytes);
  if (encryptionState === "encrypted") {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot encrypt an already-encrypted PDF without decrypted bytes.",
    );
  }
  if (encryptionState === "unknown") {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot encrypt PDF: PDF encryption status could not be determined.",
    );
  }
  const { rootRef, infoRef } = extractTrailerRefs(fullText);
  const algorithm: PdfEncryptionAlgorithm = options.algorithm ?? "aes-256";
  const documentId =
    options.documentId && options.documentId.length === 16 ? options.documentId : randomBytes(16);
  const documentIdHex = bytesToHex(documentId).toUpperCase();
  const permissionFlags = resolvePdfPermissionFlags(options);
  const plan = buildSecurityPlan(algorithm, options, permissionFlags, documentId);

  const objectsById = new Map<number, ParsedIndirectObject>();
  for (const obj of objects) objectsById.set(obj.objectNumber, obj);
  const streamCtx: StreamEncryptionContext = {
    objectsById,
    claimedIndirectLengths: new Map(),
    indirectLengthUpdates: new Map(),
    encryptedStreams: [],
  };

  const encryptObjNum = objects.reduce((max, obj) => Math.max(max, obj.objectNumber), 0) + 1;
  assertPdfObjectNumber(encryptObjNum);
  const encodedObjects: ParsedIndirectObject[] = [];
  try {
    for (const obj of objects) {
      const objKey = plan.objectKey(obj.objectNumber, obj.generationNumber);
      try {
        const encryptedBody = encryptObjectBody(
          obj.objectNumber,
          obj.bodyBytes,
          objKey,
          plan.cipher,
          streamCtx,
        );
        encodedObjects.push({
          objectNumber: obj.objectNumber,
          generationNumber: obj.generationNumber,
          bodyBytes: encryptedBody,
        });
      } finally {
        zeroizeBytes(objKey);
      }
    }
  } finally {
    plan.dispose();
  }

  applyIndirectLengthUpdates(encodedObjects, streamCtx.indirectLengthUpdates);
  verifyEncryptedStreamLengths(encodedObjects, streamCtx.encryptedStreams);

  const chunks: Uint8Array[] = [];
  const offsets = new Map<number, number>();
  const generations = new Map<number, number>();
  let cursor = 0;
  const pushBytes = (chunk: Uint8Array): void => {
    chunks.push(chunk);
    cursor += chunk.length;
  };

  pushBytes(encodeLatin1(plan.pdfHeader));
  for (const obj of encodedObjects) {
    offsets.set(obj.objectNumber, cursor);
    generations.set(obj.objectNumber, obj.generationNumber);
    pushBytes(ASCII_ENCODER.encode(`${obj.objectNumber} ${obj.generationNumber} obj`));
    pushBytes(obj.bodyBytes);
    pushBytes(ASCII_ENCODER.encode("endobj\n"));
  }

  offsets.set(encryptObjNum, cursor);
  pushBytes(ASCII_ENCODER.encode(`${encryptObjNum} 0 obj\n${plan.encryptDictBody}\nendobj\n`));

  const xrefOffset = cursor;
  const totalSize = encryptObjNum + 1;
  pushBytes(ASCII_ENCODER.encode(formatClassicXref(offsets, generations)));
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
