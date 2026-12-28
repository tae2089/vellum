import { DOCX_MAX_TABLE_COLS } from "../../office-limits.js";
import type { DocxTableFloatProps, DocxTableRowHeight } from "../docx-types.js";
import { getXmlAttr, matchTagBlocks, parseMeasure, readToggle } from "../docx-xml.js";

function parseTwipsAttrOpt(header: string, attr: string): number | undefined {
  const num = parseMeasure(getXmlAttr(header, attr));
  return Number.isFinite(num) ? num / 20 : undefined;
}

// OOXML uses fiftieths of a percent, or explicit percentages in strict documents.
export function tableWidthRatio(tblPr: string) {
  const width = matchTagBlocks(tblPr, "w:tblW")[0];
  if (!width || getXmlAttr(width.header, "w:type") !== "pct") return;
  const raw = getXmlAttr(width.header, "w:w")?.trim() ?? "";
  const ratio = raw.endsWith("%") ? Number(raw.slice(0, -1)) / 100 : Number(raw) / 5000;
  return Number.isFinite(ratio) && ratio > 0 ? Math.min(1, ratio) : undefined;
}

export function parseTableIndentPt(tblPr: string): number | undefined {
  const ind = matchTagBlocks(tblPr, "w:tblInd")[0];
  if (!ind) return undefined;
  const type = getXmlAttr(ind.header, "w:type")?.toLowerCase();
  if (type === "pct" || type === "nil") return undefined;
  return parseTwipsAttrOpt(ind.header, "w:w");
}

function parseAnchorKind(raw: string | null): "page" | "margin" | "text" | undefined {
  const lower = raw?.toLowerCase();
  if (lower === "page" || lower === "margin" || lower === "text") return lower;
  return undefined;
}

const Y_SPECS = ["top", "center", "bottom", "inside", "outside"] as const;
const X_SPECS = ["left", "center", "right", "inside", "outside"] as const;

export function parseTableFloatProps(tblPr: string): DocxTableFloatProps | undefined {
  const p = matchTagBlocks(tblPr, "w:tblpPr")[0];
  if (!p) return undefined;
  const xPt = parseTwipsAttrOpt(p.header, "w:tblpX") ?? 0;
  const yPt = parseTwipsAttrOpt(p.header, "w:tblpY") ?? 0;
  const horzAnchor = parseAnchorKind(getXmlAttr(p.header, "w:horzAnchor"));
  const vertAnchor = parseAnchorKind(getXmlAttr(p.header, "w:vertAnchor"));
  const leftFromTextPt = parseTwipsAttrOpt(p.header, "w:leftFromText");
  const rightFromTextPt = parseTwipsAttrOpt(p.header, "w:rightFromText");
  const topFromTextPt = parseTwipsAttrOpt(p.header, "w:topFromText");
  const bottomFromTextPt = parseTwipsAttrOpt(p.header, "w:bottomFromText");
  const spec = getXmlAttr(p.header, "w:tblpXSpec");
  const xSpec = X_SPECS.find((value) => value === spec);
  const vertical = getXmlAttr(p.header, "w:tblpYSpec");
  const ySpec = Y_SPECS.find((value) => value === vertical);
  const overlap = matchTagBlocks(tblPr, "w:tblOverlap")[0]?.header ?? "";
  return {
    xPt,
    yPt,
    ...(getXmlAttr(overlap, "w:val") === "never" ? { noOverlap: true } : {}),
    ...(xSpec ? { xSpec } : {}),
    ...(ySpec ? { ySpec } : {}),
    ...(horzAnchor ? { horzAnchor } : {}),
    ...(vertAnchor ? { vertAnchor } : {}),
    ...(leftFromTextPt !== undefined ? { leftFromTextPt } : {}),
    ...(rightFromTextPt !== undefined ? { rightFromTextPt } : {}),
    ...(topFromTextPt !== undefined ? { topFromTextPt } : {}),
    ...(bottomFromTextPt !== undefined ? { bottomFromTextPt } : {}),
  };
}

export function parseRowHeight(trPr: string): DocxTableRowHeight | undefined {
  const trH = matchTagBlocks(trPr, "w:trHeight")[0];
  if (!trH) return undefined;
  const heightPt = parseTwipsAttrOpt(trH.header, "w:val");
  if (heightPt === undefined || heightPt <= 0) return undefined;
  const ruleRaw = getXmlAttr(trH.header, "w:hRule")?.toLowerCase();
  const rule: DocxTableRowHeight["rule"] =
    ruleRaw === "exact" ? "exact" : ruleRaw === "auto" ? "auto" : "atLeast";
  return { heightPt, rule };
}

export function parseGridBefore(trPr: string): number {
  const gb = matchTagBlocks(trPr, "w:gridBefore")[0];
  if (!gb) return 0;
  const raw = Number.parseInt(getXmlAttr(gb.header, "w:val") ?? "0", 10);
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return Math.min(raw, DOCX_MAX_TABLE_COLS);
}

export function parseTableHeaderFlag(trPr: string): boolean {
  return readToggle(trPr, "w:tblHeader") ?? false;
}
