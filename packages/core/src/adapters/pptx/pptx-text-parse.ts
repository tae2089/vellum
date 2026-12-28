import { decodeXmlEntities, getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { matchBalancedTags } from "../office-xml-balance.js";
import {
  clampPptxLevel,
  getPptxAutoTypesMap,
  nextPptxAutoNum,
  pptxAutoNumWarning,
  recordPptxAutoNumStep,
  resetDeeperPptxCounters,
} from "./pptx-autonum.js";
import {
  mergeBulletStyleProps,
  type PptxBulletStyleProps,
  parseBulletStyleProps,
  resolveParagraphBulletAppearance,
  toPptxBulletResult,
} from "./pptx-bullet-utils.js";
import { parsePptxRunLink } from "./pptx-links.js";
import { appendRunText, readRunPaint } from "./pptx-run-paint.js";
import {
  buildInheritedRunStyle,
  extractPptxMathText,
  mergeRunFontsWithFallback,
  parseLetterSpacingPt,
  parsePptxTabStops,
  resolveInlineMathAlternateContent,
  resolveRunColorNoHighlight,
} from "./pptx-text-layout.js";
import { type PptxLevelStyle, parseXmlBool } from "./pptx-text-styles.js";
import type { PptxThemeColors } from "./pptx-theme.js";
import type { PptxParagraph, PptxRun } from "./pptx-types.js";

function parseRunFlags(header: string, fallbackBold: boolean, fallbackItalic: boolean) {
  const bold = parseXmlBool(getXmlAttr(header, "b")) ?? fallbackBold;
  const italic = parseXmlBool(getXmlAttr(header, "i")) ?? fallbackItalic;
  const uAttr = getXmlAttr(header, "u");
  const sAttr = getXmlAttr(header, "strike");
  const blRaw = Number.parseInt(getXmlAttr(header, "baseline") ?? "", 10);
  return {
    bold,
    italic,
    underline: Boolean(uAttr && uAttr !== "none"),
    strike: Boolean(sAttr && sAttr !== "noStrike"),
    baseline: Number.isFinite(blRaw) && blRaw !== 0 ? blRaw : undefined,
    capAll: getXmlAttr(header, "cap")?.toLowerCase() === "all",
  };
}

function pickRunColor(
  explicit: string | null,
  hasLink: boolean,
  theme: PptxThemeColors,
  fallbackColor: string | undefined,
): string {
  if (explicit) return explicit;
  if (hasLink) return theme.get("hlink") ?? "#2563eb";
  return fallbackColor ?? "#0f172a";
}

function parseRunStyle(
  runBody: string,
  theme: PptxThemeColors,
  fallback: PptxLevelStyle,
  fontScale = 1,
  rels?: ReadonlyMap<string, string>,
): { style: Omit<PptxRun, "text">; capAll: boolean } {
  const baseFont = (fallback.fontSize ?? 16) * fontScale;
  const rPr = matchTagBlocks(runBody, "a:rPr")[0];
  if (!rPr) {
    return { style: buildInheritedRunStyle(fallback, fontScale), capAll: false };
  }
  const sz = Number.parseInt(getXmlAttr(rPr.header, "sz") ?? "0", 10);
  const fontSize = sz > 0 ? (sz / 100) * fontScale : baseFont;
  const letterSpacingPt = parseLetterSpacingPt(rPr.header, fontScale);
  const flags = parseRunFlags(rPr.header, Boolean(fallback.bold), Boolean(fallback.italic));
  const colors = resolveRunColorNoHighlight(rPr.body, theme);
  const link = parsePptxRunLink(rPr.body, rels);
  const hasLink = Boolean(link.hyperlink || link.destSlidePath);
  return {
    style: {
      fontSize,
      bold: flags.bold,
      ...readRunPaint(rPr.header, rPr.body, theme),
      ...(flags.italic ? { italic: true } : {}),
      ...(flags.underline || hasLink ? { underline: true } : {}),
      ...(flags.strike ? { strike: true } : {}),
      ...(flags.baseline !== undefined ? { baseline: flags.baseline } : {}),
      ...(colors.highlightColor ? { highlightColor: colors.highlightColor } : {}),
      ...mergeRunFontsWithFallback(rPr.body, theme, fallback),
      ...(letterSpacingPt !== undefined ? { letterSpacingPt } : {}),
      ...(link.hyperlink ? { hyperlink: link.hyperlink } : {}),
      ...(link.destSlidePath ? { destSlidePath: link.destSlidePath } : {}),
      color: pickRunColor(colors.color, hasLink, theme, fallback.color),
    },
    capAll: flags.capAll,
  };
}

function parseBulletMarker(
  own: PptxBulletStyleProps,
  pPrBody: string,
  lvl: number,
  autoCounters: Map<string, number>,
  fallback: PptxLevelStyle,
  autoTypes: Map<string, string>,
): { listMarker?: string; bulletImagePath?: string; warning?: string } {
  recordPptxAutoNumStep(autoCounters);
  if (own.buNone) {
    resetDeeperPptxCounters(autoCounters, autoTypes, lvl - 1);
    return {};
  }
  if (own.bulletImagePath || own.bulletWarning) {
    resetDeeperPptxCounters(autoCounters, autoTypes, lvl - 1);
    return toPptxBulletResult({ ...own, listMarker: own.listMarker ?? "•" });
  }
  if (own.buCharRaw !== undefined) {
    resetDeeperPptxCounters(autoCounters, autoTypes, lvl - 1);
    return toPptxBulletResult(mergeBulletStyleProps(fallback, own));
  }
  const autoType = own.buAutoNum ?? (fallback.buNone ? undefined : fallback.buAutoNum);
  if (autoType) {
    const buAuto = matchTagBlocks(pPrBody, "a:buAutoNum")[0];
    // NaN means "not written": the number then continues the list instead of restarting it.
    const rawStartAt = Number.parseInt((buAuto && getXmlAttr(buAuto.header, "startAt")) ?? "", 10);
    const listMarker = nextPptxAutoNum(lvl, autoType, rawStartAt, autoCounters, autoTypes);
    return { listMarker, ...pptxAutoNumWarning(autoType) };
  }
  resetDeeperPptxCounters(autoCounters, autoTypes, lvl - 1);
  return fallback.buNone ? {} : toPptxBulletResult(mergeBulletStyleProps(fallback, own));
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

function parseSpacingValue(
  pPrBody: string,
  tag: string,
  refFontSize: number,
): { pts?: number; pct?: number } {
  const blk = matchTagBlocks(pPrBody, tag)[0];
  if (!blk) return {};
  const ptsBlk = matchTagBlocks(blk.body, "a:spcPts")[0];
  if (ptsBlk) {
    const val = Number.parseInt(getXmlAttr(ptsBlk.header, "val") ?? "", 10);
    if (Number.isFinite(val)) return { pts: val / 100 };
  }
  const pctBlk = matchTagBlocks(blk.body, "a:spcPct")[0];
  if (pctBlk) {
    const val = Number.parseInt(getXmlAttr(pctBlk.header, "val") ?? "", 10);
    if (Number.isFinite(val)) return { pct: val / 100000, pts: (val / 100000) * refFontSize };
  }
  return {};
}

function parseParaAlign(
  pPr: { header: string } | undefined,
  fallback: PptxParagraph["align"] | undefined,
): PptxParagraph["align"] {
  const algn = pPr ? getXmlAttr(pPr.header, "algn") : null;
  if (algn === "dist") return "distributed";
  if (algn === "ctr") return "center";
  if (algn === "r") return "right";
  if (algn === "just" || algn === "justLow") return "justify";
  if (algn === "l") return "left";
  return fallback ?? "left";
}

function parseIntAttrOrUndefined(header: string | undefined, attr: string): number | undefined {
  if (!header) return undefined;
  const n = Number.parseInt(getXmlAttr(header, attr) ?? "", 10);
  return Number.isFinite(n) ? n / 12700 : undefined;
}

function resolveParaLayoutProps(
  pPr: { header: string; body: string } | undefined,
  lvl: number,
  inherited: PptxLevelStyle,
  refFontSize: number,
) {
  const lnSpc = pPr ? parseSpacingValue(pPr.body, "a:lnSpc", refFontSize) : {};
  const spcBef = pPr ? parseSpacingValue(pPr.body, "a:spcBef", refFontSize) : {};
  const spcAft = pPr ? parseSpacingValue(pPr.body, "a:spcAft", refFontSize) : {};
  const tabStops = (pPr ? parsePptxTabStops(pPr.body) : undefined) ?? inherited.tabStops;
  const rawDefTabSz = parseIntAttrOrUndefined(pPr?.header, "defTabSz") ?? inherited.defTabSz;
  const defTabSz = rawDefTabSz !== undefined && rawDefTabSz > 0 ? rawDefTabSz : undefined;
  return {
    align: parseParaAlign(pPr, inherited.align),
    marginLeft: parseIntAttrOrUndefined(pPr?.header, "marL") ?? inherited.marginLeft ?? lvl * 18,
    indent: parseIntAttrOrUndefined(pPr?.header, "indent") ?? inherited.indent,
    spacing: {
      ...(lnSpc.pct !== undefined ? { lineSpacingPct: lnSpc.pct } : {}),
      ...(lnSpc.pct === undefined && lnSpc.pts !== undefined ? { lineSpacingPts: lnSpc.pts } : {}),
      ...(spcBef.pts !== undefined ? { spaceBefore: spcBef.pts } : {}),
      ...(spcAft.pts !== undefined ? { spaceAfter: spcAft.pts } : {}),
      ...(tabStops ? { tabStops } : {}),
      ...(defTabSz !== undefined ? { defTabSz } : {}),
    },
  };
}

const PARA_INLINE_TAGS = [
  "a:r",
  "a:br",
  "a:fld",
  "mc:AlternateContent",
  "a14:m",
  "m:oMathPara",
  "m:oMath",
] as const;

function appendStyledFallbackRuns(
  altBody: string,
  runs: PptxRun[],
  parseStyledRun: (rBody: string) => { style: Omit<PptxRun, "text">; capAll: boolean },
): boolean {
  const fbBody = matchTagBlocks(altBody, "mc:Fallback")[0]?.body ?? "";
  const fbRuns = matchBalancedTags(fbBody, ["a:r"]);
  if (fbRuns.length === 0) return false;
  for (const r of fbRuns) {
    const parsed = parseStyledRun(r.body);
    const rawText = readInlineText(r.body);
    const text = parsed.capAll ? rawText.toUpperCase() : rawText;
    appendRunText(runs, parsed.style, text);
  }
  return true;
}

function appendAlternateOrMathNode(
  node: { tag: string; body: string },
  lastStyle: Omit<PptxRun, "text">,
  runs: PptxRun[],
  parseStyledRun: (rBody: string) => { style: Omit<PptxRun, "text">; capAll: boolean },
): string | undefined {
  if (node.tag === "mc:AlternateContent") {
    const resolved = resolveInlineMathAlternateContent(node.body);
    if (resolved.usedFallback && appendStyledFallbackRuns(node.body, runs, parseStyledRun)) {
      return resolved.warning;
    }
    if (resolved.text) runs.push({ text: resolved.text, ...lastStyle });
    return resolved.warning;
  }
  const math = extractPptxMathText(node.body);
  if (math.text) runs.push({ text: math.text, ...lastStyle });
  return math.partial
    ? "PPTX math equation (a14:m) contains partially unsupported syntax."
    : undefined;
}

function collectParagraphRuns(
  xml: string,
  theme: PptxThemeColors,
  slideNumber: number,
  inherited: PptxLevelStyle,
  fontScale = 1,
  rels?: ReadonlyMap<string, string>,
): { runs: PptxRun[]; lastColor: string; warning?: string } {
  const runs: PptxRun[] = [];
  let lastStyle = buildInheritedRunStyle(inherited, fontScale);
  let warning: string | undefined;
  const parseStyledRun = (rBody: string) => parseRunStyle(rBody, theme, inherited, fontScale, rels);
  for (const node of matchBalancedTags(xml, PARA_INLINE_TAGS)) {
    if (node.tag === "a:br") {
      runs.push({ text: "\n", ...lastStyle });
      continue;
    }
    if (node.tag === "mc:AlternateContent" || node.tag === "a14:m" || node.tag.startsWith("m:")) {
      warning ??= appendAlternateOrMathNode(node, lastStyle, runs, parseStyledRun);
      continue;
    }
    const parsed = parseStyledRun(node.body);
    lastStyle = parsed.style;
    const rawText = resolveFieldOrRunText(node.tag, node.full, node.body, slideNumber);
    const text = parsed.capAll ? rawText.toUpperCase() : rawText;
    appendRunText(runs, lastStyle, text);
  }
  return { runs, lastColor: lastStyle.color, ...(warning ? { warning } : {}) };
}

function buildEmptyParagraph(
  xml: string,
  inherited: PptxLevelStyle,
  color: string,
  align: PptxParagraph["align"],
  marginLeft: number,
): PptxParagraph {
  const endPara = matchTagBlocks(xml, "a:endParaRPr")[0];
  const endSz = endPara ? Number.parseInt(getXmlAttr(endPara.header, "sz") ?? "0", 10) : 0;
  return {
    text: "",
    fontSize: endSz > 0 ? endSz / 100 : (inherited.fontSize ?? 16),
    bold: false,
    color,
    align,
    runs: [],
    ...(marginLeft > 0 ? { marginLeft } : {}),
  };
}

function buildPopulatedParagraph(
  combined: string,
  runs: PptxRun[],
  lastColor: string,
  refFontSize: number,
  inherited: PptxLevelStyle,
  layout: ReturnType<typeof resolveParaLayoutProps>,
  bullet: { listMarker?: string; bulletImagePath?: string },
  bulletStyle: { bulletColor?: string; bulletFontSize?: number },
  warning?: string,
): PptxParagraph {
  const first = runs[0];
  return {
    text: combined,
    fontSize: first?.fontSize ?? refFontSize,
    bold: first?.bold ?? Boolean(inherited.bold),
    color: first?.color ?? lastColor,
    align: layout.align,
    runs,
    ...(bullet.listMarker ? { listMarker: bullet.listMarker } : {}),
    ...(bullet.bulletImagePath ? { bulletImagePath: bullet.bulletImagePath } : {}),
    ...bulletStyle,
    ...(layout.marginLeft > 0 ? { marginLeft: layout.marginLeft } : {}),
    ...(layout.indent !== undefined ? { indent: layout.indent } : {}),
    ...layout.spacing,
    ...(warning ? { warning } : {}),
  };
}

/** Parses a PPTX `<a:p>` preserving inherited styles, per-run styles, `<a:br/>`, spacing, and bullets (#669, #1474, #1574, #1588, #1667, #1675, #1682, #1690). */
export function parsePptxParagraph(
  xml: string,
  theme: PptxThemeColors,
  slideNumber: number,
  autoCounters: Map<string, number>,
  getInheritedStyle?: (lvl: number) => PptxLevelStyle,
  fontScale = 1,
  autoTypes: Map<string, string> = getPptxAutoTypesMap(autoCounters),
  rels?: ReadonlyMap<string, string>,
): PptxParagraph | null {
  const pPr = matchTagBlocks(xml, "a:pPr")[0];
  const lvl = clampPptxLevel(pPr ? Number.parseInt(getXmlAttr(pPr.header, "lvl") ?? "0", 10) : 0);
  const inherited = getInheritedStyle?.(lvl) ?? {};
  const ownBullet = parseBulletStyleProps(pPr?.body ?? "", theme, rels);
  const bullet = parseBulletMarker(
    ownBullet,
    pPr?.body ?? "",
    lvl,
    autoCounters,
    inherited,
    autoTypes,
  );
  const {
    runs,
    lastColor,
    warning: runWarn,
  } = collectParagraphRuns(xml, theme, slideNumber, inherited, fontScale, rels);
  const warning = runWarn ?? bullet.warning;
  const refFontSize = runs[0]?.fontSize ?? (inherited.fontSize ?? 16) * fontScale;
  const layout = resolveParaLayoutProps(pPr, lvl, inherited, refFontSize);
  const combined = runs.map((r) => r.text).join("");
  if (!combined.trim()) {
    return {
      ...buildEmptyParagraph(xml, inherited, lastColor, layout.align, layout.marginLeft),
      ...layout.spacing,
      ...(warning ? { warning } : {}),
    };
  }
  const hasBullet = Boolean(bullet.listMarker || bullet.bulletImagePath);
  const bulletStyle = hasBullet
    ? resolveParagraphBulletAppearance(ownBullet, inherited, refFontSize, fontScale)
    : {};
  return buildPopulatedParagraph(
    combined,
    runs,
    lastColor,
    refFontSize,
    inherited,
    layout,
    bullet,
    bulletStyle,
    warning,
  );
}
