import { resolveOfficeAlternates } from "../office-alternates.js";
import { dateElementText, type FieldStyle, pageFieldToken } from "./docx-page/body-fields.js";
import { displayFieldText, overstrikeStyle } from "./docx-page/display-field.js";
import { runLanguage } from "./docx-page/month-name.js";
import { symbolFallback, symbolText } from "./docx-page/symbol-fonts.js";
import { parseRuby } from "./docx-ruby.js";
import type { DocxRunBudget } from "./docx-run-limits.js";
import { createParagraphFromMeta, type ParagraphMeta } from "./docx-style-props.js";
import type { DocxBlock, DocxRun, DocxRunStyle } from "./docx-types.js";
import { getXmlAttr, matchTagBlocks } from "./docx-xml.js";
import { decodeXmlTextWithCdata } from "./docx-xml-utils.js";

export type ParagraphSegment = { kind: "runs"; runs: DocxRun[] } | { kind: "pageBreak" };

export interface ParagraphFieldFrame {
  instr: string;
  inResult: boolean;
  href?: string;
  /** Text from `w:ffData`, shown only when the field saved no result (#2634). */
  fallback?: string;
  /** `w:checkBox/w:size` in points; `w:sizeAuto` follows the surrounding text. */
  fallbackSize?: number;
  /** A `PAGE`/`NUMPAGES` field: its saved result is replaced during layout (#2743). */
  pageField?: string;
  saved?: string;
}

function decodeSymbolChar(attrs: string): string {
  const cp = Number.parseInt(getXmlAttr(attrs, "w:char") ?? "", 16);
  if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff) return "";
  // Without a font name, codes in the private use area are read as Wingdings, as before.
  const font = getXmlAttr(attrs, "w:font") || (cp >= 0xf000 && cp <= 0xf0ff ? "Wingdings" : "");
  return symbolFallback(font, cp) ?? String.fromCodePoint(cp);
}

function isCheckedFlag(parentXml: string, tag: "w:checked" | "w:default"): boolean | undefined {
  const blk = matchTagBlocks(parentXml, tag)[0];
  if (!blk) return undefined;
  const val = getXmlAttr(blk.header, "w:val")?.toLowerCase();
  if (val === null || val === undefined || val === "") return true;
  return val === "1" || val === "true" || val === "on";
}

/** Extracts display text for legacy `FORMCHECKBOX`, `FORMDROPDOWN`, and `FORMTEXT` fields (#1702). */
export function extractLegacyFormFieldText(fldCharBody: string): string {
  const ffData = matchTagBlocks(fldCharBody, "w:ffData")[0]?.body;
  if (!ffData) return "";
  const cb = matchTagBlocks(ffData, "w:checkBox")[0]?.body;
  if (cb !== undefined) {
    const checked = isCheckedFlag(cb, "w:checked") ?? isCheckedFlag(cb, "w:default") ?? false;
    return checked ? "☑" : "☐";
  }
  const dd = matchTagBlocks(ffData, "w:ddList")[0]?.body;
  if (dd !== undefined) {
    const entries = matchTagBlocks(dd, "w:listEntry").map(
      (e) => getXmlAttr(e.header, "w:val") ?? "",
    );
    const idxRaw =
      getXmlAttr(matchTagBlocks(dd, "w:result")[0]?.header ?? "", "w:val") ??
      getXmlAttr(matchTagBlocks(dd, "w:default")[0]?.header ?? "", "w:val") ??
      "0";
    const idx = Number.parseInt(idxRaw, 10);
    const safeIdx = Number.isFinite(idx) && idx >= 0 && idx < entries.length ? idx : 0;
    return entries[safeIdx] ?? "";
  }
  const ti = matchTagBlocks(ffData, "w:textInput")[0]?.body;
  if (ti !== undefined) {
    return getXmlAttr(matchTagBlocks(ti, "w:default")[0]?.header ?? "", "w:val") ?? "";
  }
  return "";
}

export function parseHyperlinkFieldInstr(instr: string): string | undefined {
  const ref = /^\s*(?:PAGE)?REF\s+(?:"([^"]+)"|([^\s\\]+))(?=\s).*?\\h(?:\s|$)/is.exec(instr);
  if (ref) return `#${ref[1] ?? ref[2]}`;
  const anchor = /\bHYPERLINK\s+\\l\s+"([^"]+)"/i.exec(instr)?.[1];
  if (anchor) return `#${anchor}`;
  const url = /\bHYPERLINK\s+"([^"]+)"/i.exec(instr)?.[1];
  return url || undefined;
}

function activeFieldHyperlink(stack: ParagraphFieldFrame[] | undefined): string | undefined {
  if (!stack) return undefined;
  for (let i = stack.length - 1; i >= 0; i--) {
    const f = stack[i];
    if (f?.inResult && f.href) return f.href;
  }
  return undefined;
}

function appendRunText(
  textParts: string[],
  style: DocxRunStyle,
  hyperlink: string | undefined,
  currentRuns: DocxRun[],
  budget?: DocxRunBudget,
): void {
  let text = textParts.join("");
  textParts.length = 0;
  if (text.length === 0) return;
  if (budget && !budget.tryConsumeRun()) return;
  // Symbol fonts are rarely installed: show the same characters in Unicode (#2508).
  const decoded = symbolText(style.fontFamily ?? "", text);
  if (decoded !== undefined) {
    text = decoded;
    style = { ...style, fontFamily: "sans-serif" };
  }
  const sharedLink = hyperlink && budget ? budget.internHyperlink(hyperlink) : hyperlink;
  currentRuns.push({ text, style, ...(sharedLink ? { hyperlink: sharedLink } : {}) });
}

function pushNoteReferenceRun(
  tag: "footnoteReference" | "endnoteReference",
  attrs: string,
  textParts: string[],
  style: DocxRunStyle,
  hyperlink: string | undefined,
  getCurrentRuns: () => DocxRun[],
  budget?: DocxRunBudget,
): void {
  const refId = getXmlAttr(attrs, "w:id");
  if (!refId || refId === "-1" || refId === "0") return;
  const customMark = getXmlAttr(attrs, "w:customMarkFollows")?.toLowerCase();
  const skipMark = customMark === "1" || customMark === "true";
  appendRunText(textParts, style, hyperlink, getCurrentRuns(), budget);
  if (budget && !budget.tryConsumeRun()) return;
  getCurrentRuns().push({
    text: skipMark ? "" : `[${refId}]`,
    style: { ...style, fontSize: Math.max(7, style.fontSize * 0.78) },
    ...(tag === "footnoteReference" ? { footnoteRefId: refId } : { endnoteRefId: refId }),
  });
}

function newFieldFrame(body = ""): ParagraphFieldFrame {
  const fallback = extractLegacyFormFieldText(body);
  const size = /<w:checkBox>[\s\S]*?<w:size w:val="(\d+)"/.exec(body)?.[1];
  return {
    instr: "",
    inResult: false,
    ...(fallback ? { fallback } : {}),
    ...(size ? { fallbackSize: Number(size) / 2 } : {}),
  };
}

function handleFldCharToken(
  attrs: string,
  body: string | undefined,
  textParts: string[],
  style: DocxRunStyle,
  getCurrentRuns: () => DocxRun[],
  hyperlink: string | undefined,
  fieldState: ParagraphFieldFrame[] | undefined,
  budget?: DocxRunBudget,
): void {
  const fldType = getXmlAttr(attrs, "w:fldCharType")?.toLowerCase();
  if (fldType === "begin") {
    fieldState?.push(newFieldFrame(body));
  } else if (fldType === "separate") {
    const top = fieldState?.at(-1);
    if (top) {
      top.inResult = true;
      top.pageField = pageFieldToken(top.instr);
      const rawHref = parseHyperlinkFieldInstr(top.instr);
      top.href = rawHref && budget ? budget.internHyperlink(rawHref) : rawHref;
    }
  } else if (fldType === "end") {
    const frame = fieldState?.at(-1);
    const href = hyperlink ?? activeFieldHyperlink(fieldState);
    appendRunText(textParts, style, href, getCurrentRuns(), budget);
    // Inside another field's instruction the number is not shown (#2629).
    if (!fieldState?.slice(0, -1).some((outer) => !outer.inResult))
      appendPageField(frame, style, href, getCurrentRuns, budget);
    if (frame?.fallback) {
      const sized = frame.fallbackSize ? { ...style, fontSize: frame.fallbackSize } : style;
      appendRunText([frame.fallback], sized, href, getCurrentRuns(), budget);
    }
    fieldState?.pop();
  }
}

function appendPageField(
  frame: ParagraphFieldFrame | undefined,
  style: DocxRunStyle,
  href: string | undefined,
  getCurrentRuns: () => DocxRun[],
  budget?: DocxRunBudget,
): void {
  const shown = frame?.inResult ? "" : displayFieldText(frame?.instr ?? "");
  if (shown) {
    const own = overstrikeStyle(frame?.instr ?? "", style);
    appendRunText([shown], own, href, getCurrentRuns(), budget);
  }
  // A field without a saved result has no `separate` to classify it.
  const pageField = frame?.inResult ? frame.pageField : pageFieldToken(frame?.instr ?? "");
  if (!pageField) return;
  const fieldStyle: FieldStyle = { ...style, pageField };
  appendRunText([frame?.saved || "1"], fieldStyle, href, getCurrentRuns(), budget);
}

/** Keeps the characters a field shows; a saved result replaces the form settings. */
function pushSimpleText(text: string, textParts: string[], fieldState?: ParagraphFieldFrame[]) {
  // Before its separator a field holds only its instruction, nested results included (#2629).
  if (fieldState?.some((frame) => !frame.inResult)) return;
  const field = fieldState?.at(-1);
  if (field?.pageField) {
    field.saved = `${field.saved ?? ""}${text}`;
    return;
  }
  if (field && text) field.fallback = undefined;
  textParts.push(text);
}

function toSimpleInlineText(tag: string | undefined, attrs: string, body?: string): string | null {
  if (tag === "t") return decodeXmlTextWithCdata(body ?? "");
  if (tag === "tab" || tag === "ptab") return "\t";
  if (tag === "noBreakHyphen") return "-";
  if (tag === "cr") return "\n";
  if (tag === "sym") return decodeSymbolChar(attrs);
  return dateElementText(tag);
}

function isPositionTab(tag: string | undefined, attrs: string) {
  return tag === "ptab" && Boolean(getXmlAttr(attrs, "w:alignment"));
}

const LEADERS = ["dot", "hyphen", "underscore", "heavy", "middleDot"] as const;

function parsePositionTab(attrs: string): DocxRun["positionTab"] {
  const align = getXmlAttr(attrs, "w:alignment");
  const leader = getXmlAttr(attrs, "w:leader");
  return {
    align: align === "right" || align === "center" ? align : "left",
    indent: getXmlAttr(attrs, "w:relativeTo") === "indent",
    leader: LEADERS.find((value) => value === leader) ?? "none",
  };
}

function appendInstruction(
  body: string | undefined,
  fieldState?: ParagraphFieldFrame[],
  budget?: DocxRunBudget,
) {
  const top = fieldState?.at(-1);
  const maxLen = budget?.maxFieldInstrLength ?? 4096;
  if (top && !top.inResult && top.instr.length < maxLen) {
    top.instr += decodeXmlTextWithCdata(body ?? "").slice(0, maxLen - top.instr.length);
  }
}

function handleInlineRunMatch(
  tag: string | undefined,
  attrs: string,
  body: string | undefined,
  textParts: string[],
  style: DocxRunStyle,
  hyperlink: string | undefined,
  getCurrentRuns: () => DocxRun[],
  segments: ParagraphSegment[],
  fieldState?: ParagraphFieldFrame[],
  budget?: DocxRunBudget,
): void {
  if (isPositionTab(tag, attrs)) {
    const runs = getCurrentRuns();
    appendRunText(textParts, style, hyperlink ?? activeFieldHyperlink(fieldState), runs, budget);
    if (budget?.tryConsumeRun() !== false)
      runs.push({ text: "\t", style, positionTab: parsePositionTab(attrs) });
    return;
  }
  const simple = toSimpleInlineText(tag, attrs, body);
  if (simple !== null) {
    pushSimpleText(simple, textParts, fieldState);
    return;
  }
  const effLink = hyperlink ?? activeFieldHyperlink(fieldState);
  if (tag === "pgNum") {
    appendRunText(textParts, style, effLink, getCurrentRuns(), budget);
    const frame = { instr: "PAGE", inResult: false };
    appendPageField(frame, style, effLink, getCurrentRuns, budget);
  } else if (tag === "ruby") {
    appendRunText(textParts, style, effLink, getCurrentRuns(), budget);
    const ruby = parseRuby(body ?? "", style);
    appendRunText([ruby.text], ruby.style, effLink, getCurrentRuns(), budget);
  } else if (tag === "instrText") {
    appendInstruction(body, fieldState, budget);
  } else if (tag === "fldChar") {
    handleFldCharToken(
      attrs,
      body,
      textParts,
      style,
      getCurrentRuns,
      hyperlink,
      fieldState,
      budget,
    );
  } else if (tag === "footnoteReference" || tag === "endnoteReference") {
    pushNoteReferenceRun(tag, attrs, textParts, style, effLink, getCurrentRuns, budget);
  } else if (tag === "br" && getXmlAttr(attrs, "w:type") === "page") {
    appendRunText(textParts, style, effLink, getCurrentRuns(), budget);
    segments.push({ kind: "pageBreak" });
  } else if (tag === "br") textParts.push("\n");
}

/** Parses inline text, symbols, tabs, form fields, hyperlinks, and footnote refs in `<w:r>`. */
export function parseSingleRunBody(
  runBody: string,
  style: DocxRunStyle,
  hyperlink: string | undefined,
  getCurrentRuns: () => DocxRun[],
  segments: ParagraphSegment[],
  fieldState?: ParagraphFieldFrame[],
  budget?: DocxRunBudget,
): void {
  const inlinePattern =
    /<w:(ruby|t|tab|ptab|br|cr|noBreakHyphen|sym|fldChar|instrText|footnoteReference|endnoteReference|dayShort|dayLong|monthShort|monthLong|yearShort|yearLong|pgNum)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/w:\1>)/g;
  const textParts: string[] = [];
  // The month is named at layout time, in the language of the text around it (#3419).
  const month = runBody.includes("<w:monthLong") ? { monthName: runLanguage(runBody) } : undefined;
  const textStyle = month ? { ...style, ...month } : style;
  let match = inlinePattern.exec(runBody);
  while (match !== null) {
    handleInlineRunMatch(
      match[1],
      match[2] ?? "",
      match[3],
      textParts,
      style,
      hyperlink,
      getCurrentRuns,
      segments,
      fieldState,
      budget,
    );
    match = inlinePattern.exec(runBody);
  }
  appendRunText(
    textParts,
    textStyle,
    hyperlink ?? activeFieldHyperlink(fieldState),
    getCurrentRuns(),
    budget,
  );
}

export function stripAlternateContentFallbacks(xml: string): string {
  return resolveOfficeAlternates(xml, "docx");
}

export function stripHiddenRevisionBlocks(xml: string): string {
  return xml
    .replace(/<w:moveFrom\b[^>]*>[\s\S]*?<\/w:moveFrom>/g, "")
    .replace(/<w:del\b[^>]*>[\s\S]*?<\/w:del>/g, "");
}

export function stripBalancedXmlTags(
  xml: string,
  matches: ReadonlyArray<{ start: number; end: number }>,
): string {
  if (matches.length === 0) return xml;
  let out = "";
  let cursor = 0;
  for (const m of matches) {
    out += xml.slice(cursor, m.start);
    cursor = m.end;
  }
  return out + xml.slice(cursor);
}

/** Converts parsed run/page-break segments into DOCX paragraph and pageBreak blocks. */
export function buildParagraphBlocksFromSegments(
  segments: ParagraphSegment[],
  meta: ParagraphMeta,
  hasExtras: boolean,
): DocxBlock[] {
  const results: DocxBlock[] = [];
  let isFirstPara = true;
  for (const seg of segments) {
    if (seg.kind === "pageBreak") {
      results.push({ kind: "pageBreak" });
      continue;
    }
    if (seg.runs.length === 0 && !(isFirstPara && meta.listMarker)) continue;
    results.push(createParagraphFromMeta(seg.runs, meta, isFirstPara));
    isFirstPara = false;
  }
  if (isFirstPara && !hasExtras && results.length === 0) {
    results.push(createParagraphFromMeta([], meta, true));
  } else if (isFirstPara && meta.listMarker) {
    results.push(createParagraphFromMeta([], meta, true));
  }
  return results;
}
