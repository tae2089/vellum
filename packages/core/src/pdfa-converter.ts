import { type PdfComplianceReport, validatePdfCompliance } from "./compliance.js";
import { VellumError } from "./errors.js";
import { concatBytes } from "./pdf-crypto.js";
import { findBytesIndex, parseIndirectObjects, splitObjectStream } from "./pdf-object-parser.js";

const ASCII_ENCODER = new TextEncoder();
const UTF8_ENCODER = new TextEncoder();
const PDF_HEADER_17 = ASCII_ENCODER.encode("%PDF-1.7\n%\u00e2\u00e3\u00cf\u00d3\n");

export interface PdfAConvertOptions {
  /** BCP-47 language tag written to catalog `/Lang` (default `"en-US"`). */
  language?: string;
  /** Document title written to XMP `dc:title`. */
  title?: string;
  /** Creator tool identifier written to XMP `xmp:CreatorTool`. */
  creatorTool?: string;
  /** Adds a minimal `/StructTreeRoot` if missing (default `false`; keeps scope PDF/A-2b focused). */
  ensureStructTree?: boolean;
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
  report: PdfComplianceReport;
}

function decodeLatin1(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += String.fromCharCode(bytes[i] ?? 0);
  }
  return out;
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

function buildXmpMetadata(title: string, creatorTool: string): Uint8Array {
  const now = new Date().toISOString();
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
    `      <pdfaid:part>2</pdfaid:part>`,
    `      <pdfaid:conformance>B</pdfaid:conformance>`,
    `      <xmp:CreatorTool>${escapeXml(creatorTool)}</xmp:CreatorTool>`,
    `      <xmp:CreateDate>${now}</xmp:CreateDate>`,
    `      <xmp:ModifyDate>${now}</xmp:ModifyDate>`,
    `      <dc:title><rdf:Alt><rdf:li xml:lang="x-default">${escapeXml(title)}</rdf:li></rdf:Alt></dc:title>`,
    "    </rdf:Description>",
    "  </rdf:RDF>",
    "</x:xmpmeta>",
    '<?xpacket end="w"?>',
  ].join("\n");
  return UTF8_ENCODER.encode(xml);
}

/** Builds a compact, structurally valid 128-byte sRGB ICC profile header stub. */
function buildMinimalSrgbIccProfile(): Uint8Array {
  const buf = new Uint8Array(128);
  const view = new DataView(buf.buffer);
  view.setUint32(0, 128, false); // profile size
  buf.set(ASCII_ENCODER.encode("lcms"), 4); // preferred CMM
  buf[8] = 2; // ICC v2.1
  buf[9] = 0x10;
  buf.set(ASCII_ENCODER.encode("mntr"), 12); // display device class
  buf.set(ASCII_ENCODER.encode("RGB "), 16); // color space
  buf.set(ASCII_ENCODER.encode("XYZ "), 20); // PCS
  buf.set(ASCII_ENCODER.encode("acsp"), 36); // signature
  buf.set(ASCII_ENCODER.encode("APPL"), 40); // primary platform
  // D50 illuminant XYZ (0.9642, 1.0, 0.8249) in s15Fixed16Number
  view.setUint32(68, 0x0000f6d6, false);
  view.setUint32(72, 0x00010000, false);
  view.setUint32(76, 0x0000d32d, false);
  return buf;
}

function stripPdfDictEntry(dictText: string, key: string): { text: string; removed: number } {
  let out = dictText;
  let removed = 0;
  const patterns = [
    new RegExp(`${key}\\s+<<[\\s\\S]*?>>`, "g"),
    new RegExp(`${key}\\s+\\((?:\\\\.|[^\\\\)])*\\)`, "g"),
    new RegExp(`${key}\\s+<[^>]*>`, "g"),
    new RegExp(`${key}\\s+\\d+\\s+\\d+\\s+R\\b`, "g"),
    new RegExp(`${key}\\s+\\/[A-Za-z0-9._+-]+`, "g"),
  ];
  for (const re of patterns) {
    out = out.replace(re, () => {
      removed += 1;
      return "";
    });
  }
  return { text: out, removed };
}

function sanitizeDictionary(dictText: string): {
  text: string;
  strippedEncrypt: boolean;
  strippedActionsCount: number;
} {
  let text = dictText;
  let strippedActionsCount = 0;
  let strippedEncrypt = false;

  const enc = stripPdfDictEntry(text, "/Encrypt");
  if (enc.removed > 0) {
    text = enc.text;
    strippedEncrypt = true;
  }

  // Strip JavaScript / JS actions
  for (const key of ["/JS", "/JavaScript"]) {
    const res = stripPdfDictEntry(text, key);
    text = res.text;
    strippedActionsCount += res.removed;
  }

  // Strip /S /JavaScript action dictionaries when embedded directly
  if (/\/S\s*\/JavaScript\b/.test(text)) {
    text = text.replace(/\/S\s*\/JavaScript\b/g, "/S /Null");
    strippedActionsCount += 1;
  }

  // Remove /OpenAction or /AA if they carry JavaScript
  for (const key of ["/OpenAction", "/AA"]) {
    if (new RegExp(`${key}\\b`).test(text) && /\/(JS|JavaScript|Null)\b/.test(text)) {
      const res = stripPdfDictEntry(text, key);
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
  // Strip existing keys we are replacing cleanly
  for (const key of ["/Metadata", "/OutputIntents", "/MarkInfo", "/Lang"]) {
    prefix = stripPdfDictEntry(prefix, key).text;
  }
  const suffix = bodyText.slice(closeIdx);
  return `${prefix.trimEnd()} ${entries.join(" ")} ${suffix}`;
}

function buildIndirectStreamObject(
  objNum: number,
  dictEntries: string,
  data: Uint8Array,
): Uint8Array {
  const header = ASCII_ENCODER.encode(
    `${objNum} 0 obj\n<< ${dictEntries} /Length ${data.length} >>\nstream\n`,
  );
  const footer = ASCII_ENCODER.encode("\nendstream\nendobj\n");
  return concatBytes([header, data, footer]);
}

function detectRootObjectNumber(
  pdfText: string,
  objects: ReturnType<typeof parseIndirectObjects>,
): number {
  const rootMatch = [...pdfText.matchAll(/\/Root\s+(\d+)\s+\d+\s+R/g)].pop();
  if (rootMatch?.[1]) return Number.parseInt(rootMatch[1], 10);
  const catalog = objects.find((o) => /\/Type\s*\/Catalog\b/.test(decodeLatin1(o.bodyBytes)));
  return catalog?.objectNumber ?? 1;
}

function rewriteBodyWithSanitization(
  bodyBytes: Uint8Array,
  catalogEntries: string[] | null,
): { bodyBytes: Uint8Array; strippedEncrypt: boolean; strippedActionsCount: number } {
  const streamSplit = splitObjectStream(bodyBytes);
  if (streamSplit) {
    const dictText = decodeLatin1(bodyBytes.subarray(0, streamSplit.dictEnd));
    const san = sanitizeDictionary(dictText);
    const updatedDict = catalogEntries ? injectCatalogEntries(san.text, catalogEntries) : san.text;
    const rest = bodyBytes.subarray(streamSplit.dictEnd);
    return {
      bodyBytes: concatBytes([ASCII_ENCODER.encode(updatedDict), rest]),
      strippedEncrypt: san.strippedEncrypt,
      strippedActionsCount: san.strippedActionsCount,
    };
  }
  const dictText = decodeLatin1(bodyBytes);
  const san = sanitizeDictionary(dictText);
  const updatedDict = catalogEntries ? injectCatalogEntries(san.text, catalogEntries) : san.text;
  return {
    bodyBytes: ASCII_ENCODER.encode(updatedDict),
    strippedEncrypt: san.strippedEncrypt,
    strippedActionsCount: san.strippedActionsCount,
  };
}

function buildXrefAndTrailer(
  size: number,
  rootObjNum: number,
  offsets: Map<number, number>,
  xrefOffset: number,
): Uint8Array {
  const xrefLines = [`xref\n0 ${size}\n0000000000 65535 f \n`];
  for (let i = 1; i < size; i++) {
    const off = offsets.get(i);
    xrefLines.push(
      off !== undefined ? `${String(off).padStart(10, "0")} 00000 n \n` : "0000000000 65535 f \n",
    );
  }
  const trailer = `trailer\n<< /Size ${size} /Root ${rootObjNum} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return ASCII_ENCODER.encode(xrefLines.join("") + trailer);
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
    const isStandaloneJs = /\/S\s*\/JavaScript\b/.test(decodeLatin1(obj.bodyBytes));
    const rewritten = rewriteBodyWithSanitization(obj.bodyBytes, isCatalog ? catalogEntries : null);
    if (rewritten.strippedEncrypt) strippedEncrypt = true;
    strippedActionsCount += rewritten.strippedActionsCount;
    if (!isCatalog && isStandaloneJs && rewritten.strippedActionsCount === 0) {
      strippedActionsCount += 1;
    }
    const prefix = ASCII_ENCODER.encode(`${obj.objectNumber} ${obj.generationNumber} obj\n`);
    const suffix = ASCII_ENCODER.encode("\nendobj\n");
    pushObj(obj.objectNumber, concatBytes([prefix, rewritten.bodyBytes, suffix]));
  }
  return { strippedEncrypt, strippedActionsCount };
}

/**
 * Converts a standard PDF into a PDF/A-2b archival document by injecting XMP metadata
 * (`pdfaid:part=2`, `pdfaid:conformance=B`), an sRGB `/OutputIntents` dictionary,
 * `/MarkInfo << /Marked true >>`, and `/Lang`, while stripping `/Encrypt` and
 * JavaScript actions (`/JavaScript`, `/JS`).
 */
export function convertToPdfA2b(
  pdfBytes: Uint8Array,
  options: PdfAConvertOptions = {},
): PdfAConvertResult {
  if (
    pdfBytes.length < 8 ||
    findBytesIndex(pdfBytes.subarray(0, 8), ASCII_ENCODER.encode("%PDF-")) !== 0
  ) {
    throw new VellumError(
      "UNSUPPORTED_FORMAT",
      "Input bytes do not start with a valid %PDF- header.",
    );
  }

  const pdfText = decodeLatin1(pdfBytes);
  const objects = parseIndirectObjects(pdfBytes);
  const rootObjNum = detectRootObjectNumber(pdfText, objects);
  const language = (options.language ?? "en-US").trim() || "en-US";
  const title = options.title ?? "PDF/A-2b Document";
  const creatorTool = options.creatorTool ?? "Vellum PDF SDK";

  let maxObj = objects.reduce((acc, o) => Math.max(acc, o.objectNumber), rootObjNum);
  const metadataObjectNumber = ++maxObj;
  const iccProfileObjectNumber = ++maxObj;
  const outputIntentObjectNumber = ++maxObj;
  const structTreeObjectNumber =
    options.ensureStructTree && !/\/StructTreeRoot\b/.test(pdfText) ? ++maxObj : null;

  const catalogEntries = [
    `/Metadata ${metadataObjectNumber} 0 R`,
    `/OutputIntents [${outputIntentObjectNumber} 0 R]`,
    "/MarkInfo << /Marked true >>",
    `/Lang (${escapePdfString(language)})`,
  ];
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
  const strippedEncrypt = san.strippedEncrypt || /\/Encrypt\s+\d+\s+\d+\s+R\b/.test(pdfText);
  const strippedActionsCount = san.strippedActionsCount;

  pushObj(
    metadataObjectNumber,
    buildIndirectStreamObject(
      metadataObjectNumber,
      "/Type /Metadata /Subtype /XML",
      buildXmpMetadata(title, creatorTool),
    ),
  );
  pushObj(
    iccProfileObjectNumber,
    buildIndirectStreamObject(
      iccProfileObjectNumber,
      "/N 3 /Alternate /DeviceRGB",
      buildMinimalSrgbIccProfile(),
    ),
  );
  pushObj(
    outputIntentObjectNumber,
    ASCII_ENCODER.encode(
      `${outputIntentObjectNumber} 0 obj\n<< /Type /OutputIntent /S /GTS_PDFA1 /OutputConditionIdentifier (sRGB IEC61966-2.1) /RegistryName (http://www.color.org) /Info (sRGB IEC61966-2.1) /DestOutputProfile ${iccProfileObjectNumber} 0 R >>\nendobj\n`,
    ),
  );
  if (structTreeObjectNumber !== null) {
    pushObj(
      structTreeObjectNumber,
      ASCII_ENCODER.encode(
        `${structTreeObjectNumber} 0 obj\n<< /Type /StructTreeRoot >>\nendobj\n`,
      ),
    );
  }

  chunks.push(buildXrefAndTrailer(maxObj + 1, rootObjNum, offsets, cursor));

  const bytes = concatBytes(chunks);
  return {
    bytes,
    part: "2",
    conformance: "B",
    language,
    strippedEncrypt,
    strippedActionsCount,
    metadataObjectNumber,
    iccProfileObjectNumber,
    outputIntentObjectNumber,
    report: validatePdfCompliance(bytes),
  };
}
