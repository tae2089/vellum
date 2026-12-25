import { decodeXmlEntities, getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { matchBalancedTags } from "../office-xml-balance.js";
import { type PptxThemeColors, resolveDrawingColor } from "./pptx-theme.js";
import type { PptxParagraph, PptxRun } from "./pptx-types.js";

function parseRunStyle(runBody: string, theme: PptxThemeColors): Omit<PptxRun, "text"> {
  let fontSize = 16;
  let bold = false;
  let italic = false;
  let color = "#0f172a";
  const rPr = matchTagBlocks(runBody, "a:rPr")[0];
  if (!rPr) return { fontSize, bold, color };
  const sz = Number.parseInt(getXmlAttr(rPr.header, "sz") ?? "0", 10);
  if (sz > 0) fontSize = sz / 100;
  bold = getXmlAttr(rPr.header, "b") === "1";
  italic = getXmlAttr(rPr.header, "i") === "1";
  const solidFill = matchTagBlocks(rPr.body, "a:solidFill")[0];
  const resolved = solidFill
    ? resolveDrawingColor(solidFill.body, theme)
    : resolveDrawingColor(rPr.body, theme);
  if (resolved) color = resolved;
  return { fontSize, bold, ...(italic ? { italic: true } : {}), color };
}

function formatAutoNumber(num: number, type: string): string {
  if (type.includes("alphaLc")) return `${String.fromCharCode(96 + ((num - 1) % 26) + 1)}.`;
  if (type.includes("alphaUc")) return `${String.fromCharCode(64 + ((num - 1) % 26) + 1)}.`;
  return `${num}.`;
}

function parseBulletMarker(
  pPrBody: string,
  pPrHeader: string,
  autoCounters: Map<string, number>,
): string | undefined {
  if (matchTagBlocks(pPrBody, "a:buNone").length > 0) return undefined;
  const buChar = matchTagBlocks(pPrBody, "a:buChar")[0];
  if (buChar) {
    const ch = getXmlAttr(buChar.header, "char");
    if (!ch) return "•";
    const code = ch.codePointAt(0) ?? 0;
    return code >= 0xe000 && code <= 0xf8ff ? "•" : ch;
  }
  const buAuto = matchTagBlocks(pPrBody, "a:buAutoNum")[0];
  if (!buAuto) return undefined;
  const lvl = getXmlAttr(pPrHeader, "lvl") ?? "0";
  const startAt = Number.parseInt(getXmlAttr(buAuto.header, "startAt") ?? "1", 10);
  const base = Number.isFinite(startAt) && startAt > 0 ? startAt : 1;
  const key = `lvl:${lvl}`;
  const num = autoCounters.has(key) ? (autoCounters.get(key) ?? base) + 1 : base;
  autoCounters.set(key, num);
  return formatAutoNumber(num, getXmlAttr(buAuto.header, "type") ?? "arabicPeriod");
}

function readInlineText(body: string): string {
  return matchTagBlocks(body, "a:t")
    .map((t) => decodeXmlEntities(t.body))
    .join("");
}

function resolveFieldOrRunText(
  tag: string,
  full: string,
  body: string,
  slideNumber: number,
): string {
  const raw = readInlineText(body);
  if (tag !== "a:fld") return raw;
  const header = full.slice(0, full.indexOf(">"));
  const fldType = (getXmlAttr(header, "type") ?? "").toLowerCase();
  return fldType === "slidenum" ? String(slideNumber) : raw;
}

/** Parses a PPTX `<a:p>` preserving per-run styles, `<a:br/>`, `<a:fld>` slide numbers, and bullets. */
export function parsePptxParagraph(
  xml: string,
  theme: PptxThemeColors,
  slideNumber: number,
  autoCounters: Map<string, number>,
): PptxParagraph | null {
  const pPr = matchTagBlocks(xml, "a:pPr")[0];
  const algn = pPr ? getXmlAttr(pPr.header, "algn") : null;
  const align = algn === "ctr" ? "center" : algn === "r" ? "right" : "left";
  const listMarker = pPr ? parseBulletMarker(pPr.body, pPr.header, autoCounters) : undefined;
  const runs: PptxRun[] = [];
  let lastStyle: Omit<PptxRun, "text"> = { fontSize: 16, bold: false, color: "#0f172a" };

  for (const node of matchBalancedTags(xml, ["a:r", "a:br", "a:fld"])) {
    if (node.tag === "a:br") {
      runs.push({ text: "\n", ...lastStyle });
      continue;
    }
    const style = parseRunStyle(node.body, theme);
    lastStyle = style;
    const text = resolveFieldOrRunText(node.tag, node.full, node.body, slideNumber);
    if (text) runs.push({ text, ...style });
  }
  const combined = runs.map((r) => r.text).join("");
  if (!combined.trim()) return null;
  const first = runs[0] ?? { text: "", ...lastStyle };
  return {
    text: combined,
    fontSize: first.fontSize,
    bold: first.bold,
    color: first.color,
    align,
    runs,
    ...(listMarker ? { listMarker } : {}),
  };
}
