import { type PdfComplianceReport, validatePdfCompliance } from "./compliance.js";
import { VellumError } from "./errors.js";
import { concatBytes } from "./pdf-crypto.js";
import { stripBalancedPdfDictEntry } from "./pdf-dict-strip.js";
import { findBytesIndex, parseIndirectObjects, splitObjectStream } from "./pdf-object-parser.js";
import { decodeRawLatin1, decodeTrailerTail, encodeRawLatin1 } from "./pdf-raw-latin1.js";
import {
  auditPdfTransparency,
  embedUnembeddedFonts,
  type PdfTransparencyFinding,
} from "./pdf-ua-tagger.js";
import { buildValidSrgbIccProfile } from "./pdfa-icc-profile.js";
import { catalogHasStructTreeRoot, extractPdfASourceMetadata } from "./pdfa-metadata.js";

export { stripBalancedPdfDictEntry };

const UTF8_ENCODER = new TextEncoder();
const PDF_HEADER_17 = encodeRawLatin1("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n");

export interface PdfAConvertOptions {
  /** BCP-47 language tag written to catalog `/Lang` (default `"en-US"`). */
  language?: string;
  /** Document title written to XMP `dc:title`. */
  title?: string;
  /** Creator tool identifier written to XMP `xmp:CreatorTool`. */
  creatorTool?: string;
  /** Adds a minimal `/StructTreeRoot` if missing (default `false`; keeps scope PDF/A-2b focused). */
  ensureStructTree?: boolean;
  /** Optional TrueType font bytes attached to unembedded `/Type /Font` objects (#739). */
  embedFontBytes?: Uint8Array;
}

export interface PdfAConvertResult {
  bytes: Uint8Array;
  part: "2";
  conformance: "B";
  language: string;
  strippedEncrypt: boolean;
  strippedActionsCount: number;
  metadataObjectNumber: number;
  iccProfileObjectNumber: number;
  outputIntentObjectNumber: number;
  transparencyFindings?: PdfTransparencyFinding[];
  embeddedFallbackFontCount?: number;
  report: PdfComplianceReport;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapePdfString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function buildXmpMetadata(title: string, creatorTool: string, author?: string): Uint8Array {
  const now = new Date().toISOString();
  const creatorXml = author
    ? `      <dc:creator><rdf:Seq><rdf:li>${escapeXml(author)}</rdf:li></rdf:Seq></dc:creator>`
    : "";
  const xml = [
    '<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>',
    '<x:xmpmeta xmlns:x="adobe:ns:meta/">',
    '  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">',
    '    <rdf:Description rdf:about=""',
    '      xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/"',
    '      xmlns:dc="http://purl.org/dc/elements/1.1/"',
    '      xmlns:xmp="http://ns.adobe.com/xap/1.0/"',
    '      pdfaid:part="2"',
    '      pdfaid:conformance="B">',
    "      <pdfaid:part>2</pdfaid:part>",
    "      <pdfaid:conformance>B</pdfaid:conformance>",
    `      <xmp:CreatorTool>${escapeXml(creatorTool)}</xmp:CreatorTool>`,
    `      <xmp:CreateDate>${now}</xmp:CreateDate>`,
    `      <xmp:ModifyDate>${now}</xmp:ModifyDate>`,
    ...(creatorXml ? [creatorXml] : []),
    `      <dc:title><rdf:Alt><rdf:li xml:lang="x-default">${escapeXml(title)}</rdf:li></rdf:Alt></dc:title>`,
    "    </rdf:Description>",
    "  </rdf:RDF>",
    "</x:xmpmeta>",
    '<?xpacket end="w"?>',
  ].join("\n");
  return UTF8_ENCODER.encode(xml);
}

function sanitizeDictionary(dictText: string): {
  text: string;
  strippedEncrypt: boolean;
  strippedActionsCount: number;
} {
  let text = dictText;
  let strippedActionsCount = 0;
  const enc = stripBalancedPdfDictEntry(text, "/Encrypt");
  text = enc.text;
  const strippedEncrypt = enc.removed > 0;

  for (const key of ["/JS", "/JavaScript"]) {
    const res = stripBalancedPdfDictEntry(text, key);
    text = res.text;
    strippedActionsCount += res.removed;
  }

  if (/\/S\s*\/JavaScript\b/.test(text)) {
    text = text.replace(/\/S\s*\/JavaScript\b/g, "/S /Null");
    strippedActionsCount += 1;
  }

  for (const key of ["/OpenAction", "/AA"]) {
    if (new RegExp(`${key}\\b`).test(text) && /\/(JS|JavaScript|Null)\b/.test(text)) {
      const res = stripBalancedPdfDictEntry(text, key);
      text = res.text;
      strippedActionsCount += res.removed;
    }
  }

  return { text, strippedEncrypt, strippedActionsCount };
}

function injectCatalogEntries(bodyText: string, entries: string[]): string {
  const closeIdx = bodyText.lastIndexOf(">>");
  if (closeIdx < 0) return bodyText;
  let prefix = bodyText.slice(0, closeIdx);
  for (const key of ["/Metadata", "/OutputIntents", "/MarkInfo", "/Lang"]) {
    prefix = stripBalancedPdfDictEntry(prefix, key).text;
  }
  const suffix = bodyText.slice(closeIdx);
  return `${prefix.trimEnd()} ${entries.join(" ")} ${suffix}`;
}

function buildIndirectStreamObject(
  objNum: number,
  dictEntries: string,
  data: Uint8Array,
): Uint8Array {
  const header = encodeRawLatin1(
    `${objNum} 0 obj\n<< ${dictEntries} /Length ${data.length} >>\nstream\n`,
  );
  const footer = encodeRawLatin1("\nendstream\nendobj\n");
  return concatBytes([header, data, footer]);
}

function detectRootObjectNumber(
  pdfText: string,
  objects: ReturnType<typeof parseIndirectObjects>,
): number {
  const rootMatch = [...pdfText.matchAll(/\/Root\s+(\d+)\s+\d+\s+R/g)].pop();
  if (rootMatch?.[1]) return Number.parseInt(rootMatch[1], 10);
  const catalog = objects.find((o) => {
    const sp = splitObjectStream(o.bodyBytes);
    return /\/Type\s*\/Catalog\b/.test(
      decodeRawLatin1(sp ? o.bodyBytes.subarray(0, sp.dictEnd) : o.bodyBytes),
    );
  });
  return catalog?.objectNumber ?? 1;
}

function rewriteBodyWithSanitization(
  bodyBytes: Uint8Array,
  catalogEntries: string[] | null,
): { bodyBytes: Uint8Array; strippedEncrypt: boolean; strippedActionsCount: number } {
  const streamSplit = splitObjectStream(bodyBytes);
  const dictText = decodeRawLatin1(
    streamSplit ? bodyBytes.subarray(0, streamSplit.dictEnd) : bodyBytes,
  );
  const san = sanitizeDictionary(dictText);
  const updatedDict = catalogEntries ? injectCatalogEntries(san.text, catalogEntries) : san.text;
  const encodedDict = encodeRawLatin1(updatedDict);
  return {
    bodyBytes: streamSplit
      ? concatBytes([encodedDict, bodyBytes.subarray(streamSplit.dictEnd)])
      : encodedDict,
    strippedEncrypt: san.strippedEncrypt,
    strippedActionsCount: san.strippedActionsCount,
  };
}

function buildXrefAndTrailer(
  size: number,
  rootObjNum: number,
  offsets: Map<number, number>,
  xrefOffset: number,
  infoRef?: string,
): Uint8Array {
  const xrefLines = [`xref\n0 ${size}\n0000000000 65535 f \n`];
  for (let i = 1; i < size; i++) {
    const off = offsets.get(i);
    xrefLines.push(
      off !== undefined ? `${String(off).padStart(10, "0")} 00000 n \n` : "0000000000 65535 f \n",
    );
  }
  const infoPart = infoRef ? `/Info ${infoRef} ` : "";
  const trailer = `trailer\n<< /Size ${size} /Root ${rootObjNum} 0 R ${infoPart}>>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return encodeRawLatin1(xrefLines.join("") + trailer);
}

function serializeSourceObjects(
  objects: ReturnType<typeof parseIndirectObjects>,
  rootObjNum: number,
  catalogEntries: string[],
  pushObj: (objNum: number, raw: Uint8Array) => void,
): { strippedEncrypt: boolean; strippedActionsCount: number } {
  let strippedEncrypt = false;
  let strippedActionsCount = 0;
  for (const obj of objects) {
    const isCatalog = obj.objectNumber === rootObjNum;
    const sp = splitObjectStream(obj.bodyBytes);
    const dictSlice = sp ? obj.bodyBytes.subarray(0, sp.dictEnd) : obj.bodyBytes;
    const isStandaloneJs = /\/S\s*\/JavaScript\b/.test(decodeRawLatin1(dictSlice));
    const rewritten = rewriteBodyWithSanitization(obj.bodyBytes, isCatalog ? catalogEntries : null);
    if (rewritten.strippedEncrypt) strippedEncrypt = true;
    strippedActionsCount += rewritten.strippedActionsCount;
    if (!isCatalog && isStandaloneJs && rewritten.strippedActionsCount === 0) {
      strippedActionsCount += 1;
    }
    const prefix = encodeRawLatin1(`${obj.objectNumber} ${obj.generationNumber} obj\n`);
    const suffix = encodeRawLatin1("\nendobj\n");
    pushObj(obj.objectNumber, concatBytes([prefix, rewritten.bodyBytes, suffix]));
  }
  return { strippedEncrypt, strippedActionsCount };
}

/**
 * Converts a standard PDF into a PDF/A-2b archival document by injecting XMP metadata
 * (`pdfaid:part=2`, `pdfaid:conformance=B`), a valid sRGB ICC v2 `/OutputIntents` profile,
 * `/MarkInfo << /Marked true >>`, and `/Lang`, while stripping nested JavaScript actions.
 * Rejects encrypted PDFs where ciphertext cannot be safely converted (#398).
 */
export function convertToPdfA2b(
  pdfBytes: Uint8Array,
  options: PdfAConvertOptions = {},
): PdfAConvertResult {
  if (
    pdfBytes.length < 8 ||
    findBytesIndex(pdfBytes.subarray(0, 8), encodeRawLatin1("%PDF-")) !== 0
  ) {
    throw new VellumError(
      "UNSUPPORTED_FORMAT",
      "Input bytes do not start with a valid %PDF- header.",
    );
  }

  const trailerTail = decodeTrailerTail(pdfBytes);
  const objects = parseIndirectObjects(pdfBytes);
  const hasEncrypt =
    /\/Encrypt\s+\d+\s+\d+\s+R\b|\/Encrypt\s*<</.test(trailerTail) ||
    objects.some((o) => {
      const sp = splitObjectStream(o.bodyBytes);
      const dict = decodeRawLatin1(sp ? o.bodyBytes.subarray(0, sp.dictEnd) : o.bodyBytes);
      return /\/Encrypt\s+\d+\s+\d+\s+R\b|\/Encrypt\s*<</.test(dict);
    });
  if (hasEncrypt) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot convert an encrypted PDF to PDF/A-2b without decrypting it first.",
    );
  }

  const rootObjNum = detectRootObjectNumber(trailerTail, objects);
  const srcMeta = extractPdfASourceMetadata(trailerTail, objects, rootObjNum);
  const language = (options.language ?? srcMeta.language ?? "en-US").trim() || "en-US";
  const title = options.title ?? srcMeta.title ?? "PDF/A-2b Document";
  const author = srcMeta.author;
  const creatorTool = options.creatorTool ?? "Vellum PDF SDK";

  let maxObj = objects.reduce((acc, o) => Math.max(acc, o.objectNumber), rootObjNum);
  const metadataObjectNumber = ++maxObj;
  const iccProfileObjectNumber = ++maxObj;
  const outputIntentObjectNumber = ++maxObj;
  // Inspect only the Catalog dict (ignoring strings like `/Title (Guide to /StructTreeRoot)`) (#591).
  const hasStructTree = catalogHasStructTreeRoot(objects, rootObjNum);
  const structTreeObjectNumber = options.ensureStructTree && !hasStructTree ? ++maxObj : null;

  const catalogEntries = [
    `/Metadata ${metadataObjectNumber} 0 R`,
    `/OutputIntents [${outputIntentObjectNumber} 0 R]`,
    `/Lang (${escapePdfString(language)})`,
  ];
  // Only mark the document as tagged when a logical /StructTreeRoot actually exists (#475).
  if (hasStructTree || structTreeObjectNumber !== null) {
    catalogEntries.push("/MarkInfo << /Marked true >>");
  }
  if (structTreeObjectNumber !== null) {
    catalogEntries.push(`/StructTreeRoot ${structTreeObjectNumber} 0 R`);
  }

  const chunks: Uint8Array[] = [PDF_HEADER_17];
  const offsets = new Map<number, number>();
  let cursor = PDF_HEADER_17.length;
  const pushObj = (objNum: number, raw: Uint8Array) => {
    offsets.set(objNum, cursor);
    chunks.push(raw);
    cursor += raw.length;
  };

  const san = serializeSourceObjects(objects, rootObjNum, catalogEntries, pushObj);
  pushObj(
    metadataObjectNumber,
    buildIndirectStreamObject(
      metadataObjectNumber,
      "/Type /Metadata /Subtype /XML",
      buildXmpMetadata(title, creatorTool, author),
    ),
  );
  pushObj(
    iccProfileObjectNumber,
    buildIndirectStreamObject(
      iccProfileObjectNumber,
      "/N 3 /Alternate /DeviceRGB",
      buildValidSrgbIccProfile(),
    ),
  );
  pushObj(
    outputIntentObjectNumber,
    encodeRawLatin1(
      `${outputIntentObjectNumber} 0 obj\n<< /Type /OutputIntent /S /GTS_PDFA1 /OutputConditionIdentifier (sRGB IEC61966-2.1) /RegistryName (http://www.color.org) /Info (sRGB IEC61966-2.1) /DestOutputProfile ${iccProfileObjectNumber} 0 R >>\nendobj\n`,
    ),
  );
  if (structTreeObjectNumber !== null) {
    pushObj(
      structTreeObjectNumber,
      encodeRawLatin1(`${structTreeObjectNumber} 0 obj\n<< /Type /StructTreeRoot >>\nendobj\n`),
    );
  }
  chunks.push(buildXrefAndTrailer(maxObj + 1, rootObjNum, offsets, cursor, srcMeta.infoRef));

  let bytes = concatBytes(chunks);
  const transparencyFindings = auditPdfTransparency(bytes);
  let embeddedFallbackFontCount = 0;
  if (options.embedFontBytes) {
    const emb = embedUnembeddedFonts(bytes, options.embedFontBytes);
    bytes = emb.bytes;
    embeddedFallbackFontCount = emb.embeddedCount;
  }
  return {
    bytes,
    part: "2",
    conformance: "B",
    language,
    strippedEncrypt: san.strippedEncrypt,
    strippedActionsCount: san.strippedActionsCount,
    metadataObjectNumber,
    iccProfileObjectNumber,
    outputIntentObjectNumber,
    transparencyFindings,
    embeddedFallbackFontCount,
    report: validatePdfCompliance(bytes),
  };
}
