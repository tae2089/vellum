import type { PdfComplianceReport } from "./compliance.js";

export type PdfComplianceStatus = "pass" | "fail" | "not-applicable" | "unknown";

type Rule = readonly [
  string,
  string,
  (report: Partial<PdfComplianceReport>) => PdfComplianceStatus,
];

const rules = [
  ["PDFA_XMP", "PDFA_MISSING_XMP", (r) => present(r.hasXmpMetadata)],
  // The old API omits missing values. Only a reported issue proves absence.
  [
    "PDFA_ID",
    "PDFA_MISSING_ID",
    (r) => (r.pdfaPart?.trim() && r.pdfaConformance?.trim() ? "pass" : "unknown"),
  ],
  ["PDFA_OUTPUT_INTENTS", "PDFA_MISSING_OUTPUT_INTENTS", (r) => present(r.hasOutputIntents)],
  [
    "PDFA_FONT_EMBEDDING",
    "PDFA_UNEMBEDDED_FONT",
    (r) => counted(r.fontDescriptorCount, r.embeddedFontCount, r.fontDescriptorCount),
  ],
  ["PDFUA_STRUCTURE", "PDFUA_MISSING_STRUCT_TREE", (r) => present(r.hasStructTreeRoot)],
  ["PDFUA_MARKED", "PDFUA_NOT_MARKED", (r) => present(r.isMarked)],
  ["PDFUA_LANGUAGE", "PDFUA_MISSING_LANG", (r) => present(r.hasDocumentLang)],
  [
    "PDFUA_FIGURE_ALT",
    "PDFUA_FIGURE_MISSING_ALT",
    (r) => counted(r.figureCount, r.figureMissingAltCount, 0),
  ],
] as const satisfies readonly Rule[];

export type PdfComplianceCheckCode = (typeof rules)[number][0];
export const checkCodes = Object.freeze(rules.map(([code]) => code));

export interface PdfComplianceCheck {
  code: PdfComplianceCheckCode;
  status: PdfComplianceStatus;
}

export interface PdfComplianceSummary {
  /** Share only this projection. No messages, document values or user-defined codes. */
  checks: PdfComplianceCheck[];
  counts: Record<PdfComplianceStatus, number>;
  pdfa: PdfComplianceStatus;
  pdfua: PdfComplianceStatus;
  overall: PdfComplianceStatus;
}

function present(value: boolean | undefined): PdfComplianceStatus {
  if (typeof value !== "boolean") return "unknown";
  return value ? "pass" : "fail";
}

function counted(
  total: number | undefined,
  measured: number | undefined,
  expected: number | undefined,
): PdfComplianceStatus {
  if (
    total === undefined ||
    measured === undefined ||
    !Number.isSafeInteger(total) ||
    !Number.isSafeInteger(measured) ||
    measured < 0 ||
    measured > total
  ) {
    return "unknown";
  }
  if (total === 0) return "not-applicable";
  return measured === expected ? "pass" : "fail";
}

function aggregate(statuses: PdfComplianceStatus[]): PdfComplianceStatus {
  if (statuses.includes("fail")) return "fail";
  if (statuses.includes("unknown")) return "unknown";
  return statuses.includes("pass") ? "pass" : "not-applicable";
}

/**
 * Summarize only the SDK's supported checks. Missing evidence in a partial
 * report must never become a pass solely because a legacy flag is true.
 */
export function summarizePdfCompliance(report: Partial<PdfComplianceReport>): PdfComplianceSummary {
  const errors = new Set(
    report.issues?.filter((issue) => issue.severity === "error").map((issue) => issue.code),
  );
  const counts = { pass: 0, fail: 0, "not-applicable": 0, unknown: 0 };
  const checks = rules.map(([code, issueCode, evaluate]) => {
    let status = evaluate(report);
    if (report.unavailableChecks?.includes(code)) status = "unknown";
    else if (errors.has(issueCode)) status = "fail";
    counts[status]++;
    return { code, status };
  });
  function profile(prefix: string, legacy?: boolean) {
    const result = aggregate(
      checks.filter((item) => item.code.startsWith(prefix)).map((item) => item.status),
    );
    // A legacy failure without a corresponding supported finding is unresolved.
    return result === "pass" && legacy === false ? "unknown" : result;
  }
  const pdfa = profile("PDFA_", report.isPdfaCompliant);
  const pdfua = profile("PDFUA_", report.isPdfuaCompliant);
  return { checks, counts, pdfa, pdfua, overall: aggregate([pdfa, pdfua]) };
}
