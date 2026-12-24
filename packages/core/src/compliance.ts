export type ComplianceProfile = "pdf-a" | "pdf-ua";
export type ComplianceSeverity = "error" | "warning" | "info";

export interface PdfComplianceIssue {
  profile: ComplianceProfile;
  severity: ComplianceSeverity;
  code: string;
  message: string;
}

export interface PdfComplianceReport {
  isPdfaCompliant: boolean;
  isPdfuaCompliant: boolean;
  pdfaPart?: string;
  pdfaConformance?: string;
  hasXmpMetadata: boolean;
  hasOutputIntents: boolean;
  fontDescriptorCount: number;
  embeddedFontCount: number;
  hasStructTreeRoot: boolean;
  isMarked: boolean;
  hasDocumentLang: boolean;
  figureCount: number;
  figureMissingAltCount: number;
  issues: PdfComplianceIssue[];
}

const latin1Decoder = new TextDecoder("latin1");

function isTokenBoundary(ch: string | undefined): boolean {
  return ch === undefined || /[\s/<>[\]]/.test(ch);
}

function containsPdfName(text: string, name: string): boolean {
  let from = 0;
  while (from <= text.length - name.length) {
    const pos = text.indexOf(name, from);
    if (pos < 0) return false;
    if (isTokenBoundary(text[pos + name.length])) return true;
    from = pos + name.length;
  }
  return false;
}

function extractDictWindow(text: string, keyPos: number): string {
  const start = text.lastIndexOf("<<", keyPos);
  const safeStart = start >= 0 ? start : Math.max(0, keyPos - 256);
  const endLimit = Math.min(text.length, keyPos + 1024);
  const closePos = text.indexOf(">>", keyPos);
  const safeEnd = closePos >= 0 ? Math.min(endLimit, closePos + 2) : endLimit;
  return text.slice(safeStart, safeEnd);
}

function extractXmlTagOrAttr(text: string, name: string): string | undefined {
  const attrPattern = `${name}="`;
  const attrIdx = text.indexOf(attrPattern);
  if (attrIdx >= 0) {
    const rest = text.slice(attrIdx + attrPattern.length);
    const end = rest.indexOf('"');
    if (end >= 0) {
      const value = rest.slice(0, end).trim();
      if (value) return value;
    }
  }
  const openTag = `<${name}>`;
  const closeTag = `</${name}>`;
  const start = text.indexOf(openTag);
  if (start >= 0) {
    const rest = text.slice(start + openTag.length);
    const end = rest.indexOf(closeTag);
    if (end >= 0) {
      const value = rest.slice(0, end).trim();
      if (value) return value;
    }
  }
  return undefined;
}

function checkFontDescriptors(text: string, issues: PdfComplianceIssue[]): [number, number] {
  let total = 0;
  let embedded = 0;
  let from = 0;
  const key = "/FontDescriptor";
  while (from <= text.length - key.length) {
    const pos = text.indexOf(key, from);
    if (pos < 0) break;
    if (isTokenBoundary(text[pos + key.length])) {
      const win = extractDictWindow(text, pos);
      total += 1;
      if (
        containsPdfName(win, "/FontFile") ||
        containsPdfName(win, "/FontFile2") ||
        containsPdfName(win, "/FontFile3")
      ) {
        embedded += 1;
      }
    }
    from = pos + key.length;
  }
  if (total > embedded) {
    issues.push({
      profile: "pdf-a",
      severity: "error",
      code: "PDFA_UNEMBEDDED_FONT",
      message: `${total - embedded} of ${total} font descriptor(s) lack embedded font streams (/FontFile*)`,
    });
  }
  return [total, embedded];
}

function checkMarkInfo(text: string): boolean {
  let from = 0;
  const key = "/MarkInfo";
  while (from < text.length) {
    const pos = text.indexOf(key, from);
    if (pos < 0) return false;
    const win = extractDictWindow(text, pos);
    const mpos = win.indexOf("/Marked");
    if (mpos >= 0) {
      const rest = win.slice(mpos + "/Marked".length).trimStart();
      if (rest.startsWith("true")) return true;
    }
    from = pos + key.length;
  }
  return false;
}

function checkFigures(text: string, issues: PdfComplianceIssue[]): [number, number] {
  let count = 0;
  let missingAlt = 0;
  let from = 0;
  while (from < text.length) {
    const pos = text.indexOf("/S", from);
    if (pos < 0) break;
    const rest = text.slice(pos + 2).trimStart();
    if (rest.startsWith("/Figure") && isTokenBoundary(rest["/Figure".length])) {
      count += 1;
      if (!containsPdfName(extractDictWindow(text, pos), "/Alt")) {
        missingAlt += 1;
      }
    }
    from = pos + 2;
  }
  if (missingAlt > 0) {
    issues.push({
      profile: "pdf-ua",
      severity: "error",
      code: "PDFUA_FIGURE_MISSING_ALT",
      message: `${missingAlt} of ${count} /Figure tag(s) lack /Alt text`,
    });
  }
  return [count, missingAlt];
}

/**
 * Pure-TS fallback mirroring Rust `vellum_core::validate_pdf_compliance` for
 * environments where `vellum_core.wasm` is not initialized.
 */
export function validatePdfCompliance(pdfBytes: Uint8Array): PdfComplianceReport {
  const text = latin1Decoder.decode(pdfBytes);
  const issues: PdfComplianceIssue[] = [];

  const hasXmpMetadata = text.includes("xmpmeta") || text.includes("xpacket");
  const pdfaPart = extractXmlTagOrAttr(text, "pdfaid:part");
  const pdfaConformance = extractXmlTagOrAttr(text, "pdfaid:conformance");
  const hasOutputIntents = containsPdfName(text, "/OutputIntents");

  if (!hasXmpMetadata) {
    issues.push({
      profile: "pdf-a",
      severity: "error",
      code: "PDFA_MISSING_XMP",
      message: "Document lacks XMP metadata stream (xmpmeta/xpacket)",
    });
  }
  if (!pdfaPart || !pdfaConformance) {
    issues.push({
      profile: "pdf-a",
      severity: "error",
      code: "PDFA_MISSING_ID",
      message: "XMP metadata is missing pdfaid:part or pdfaid:conformance",
    });
  }
  if (!hasOutputIntents) {
    issues.push({
      profile: "pdf-a",
      severity: "error",
      code: "PDFA_MISSING_OUTPUT_INTENTS",
      message: "Document lacks /OutputIntents color profile dictionary",
    });
  }

  const [fontDescriptorCount, embeddedFontCount] = checkFontDescriptors(text, issues);
  const hasStructTreeRoot = containsPdfName(text, "/StructTreeRoot");
  const isMarked = checkMarkInfo(text);
  const hasDocumentLang = containsPdfName(text, "/Lang");

  if (!hasStructTreeRoot) {
    issues.push({
      profile: "pdf-ua",
      severity: "error",
      code: "PDFUA_MISSING_STRUCT_TREE",
      message: "Document lacks /StructTreeRoot logical structure tree",
    });
  }
  if (!isMarked) {
    issues.push({
      profile: "pdf-ua",
      severity: "error",
      code: "PDFUA_NOT_MARKED",
      message: "Document /MarkInfo dictionary does not specify /Marked true",
    });
  }
  if (!hasDocumentLang) {
    issues.push({
      profile: "pdf-ua",
      severity: "error",
      code: "PDFUA_MISSING_LANG",
      message: "Document catalog lacks /Lang natural language specification",
    });
  }

  const [figureCount, figureMissingAltCount] = checkFigures(text, issues);
  const isPdfaCompliant = !issues.some((i) => i.profile === "pdf-a" && i.severity === "error");
  const isPdfuaCompliant = !issues.some((i) => i.profile === "pdf-ua" && i.severity === "error");

  return {
    isPdfaCompliant,
    isPdfuaCompliant,
    ...(pdfaPart ? { pdfaPart } : {}),
    ...(pdfaConformance ? { pdfaConformance } : {}),
    hasXmpMetadata,
    hasOutputIntents,
    fontDescriptorCount,
    embeddedFontCount,
    hasStructTreeRoot,
    isMarked,
    hasDocumentLang,
    figureCount,
    figureMissingAltCount,
    issues,
  };
}
