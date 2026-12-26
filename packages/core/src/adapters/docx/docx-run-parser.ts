import type { DocxRun, DocxRunStyle } from "./docx-types.js";
import { getXmlAttr } from "./docx-xml.js";
import { decodeXmlTextWithCdata } from "./docx-xml-utils.js";

export type ParagraphSegment = { kind: "runs"; runs: DocxRun[] } | { kind: "pageBreak" };

function appendRunText(
  textParts: string[],
  style: DocxRunStyle,
  hyperlink: string | undefined,
  currentRuns: DocxRun[],
): void {
  const text = textParts.join("");
  textParts.length = 0;
  if (text.length > 0) {
    currentRuns.push({ text, style, ...(hyperlink ? { hyperlink } : {}) });
  }
}

function pushNoteReferenceRun(
  tag: "footnoteReference" | "endnoteReference",
  attrs: string,
  textParts: string[],
  style: DocxRunStyle,
  hyperlink: string | undefined,
  getCurrentRuns: () => DocxRun[],
): void {
  const refId = getXmlAttr(attrs, "w:id");
  if (!refId || refId === "-1" || refId === "0") return;
  const customMark = getXmlAttr(attrs, "w:customMarkFollows")?.toLowerCase();
  const skipMark = customMark === "1" || customMark === "true";
  appendRunText(textParts, style, hyperlink, getCurrentRuns());
  getCurrentRuns().push({
    text: skipMark ? "" : `[${refId}]`,
    style: { ...style, fontSize: Math.max(7, style.fontSize * 0.78) },
    ...(tag === "footnoteReference" ? { footnoteRefId: refId } : { endnoteRefId: refId }),
  });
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
): void {
  if (tag === "t") textParts.push(decodeXmlTextWithCdata(body ?? ""));
  else if (tag === "tab") textParts.push("\t");
  else if (tag === "noBreakHyphen") textParts.push("-");
  else if (tag === "cr") textParts.push("\n");
  else if (tag === "footnoteReference" || tag === "endnoteReference") {
    pushNoteReferenceRun(tag, attrs, textParts, style, hyperlink, getCurrentRuns);
  } else if (tag === "br" && getXmlAttr(attrs, "w:type") === "page") {
    appendRunText(textParts, style, hyperlink, getCurrentRuns());
    segments.push({ kind: "pageBreak" });
  } else if (tag === "br") textParts.push("\n");
}

/** Parses inline text, breaks, tabs, non-breaking hyphens, and footnote/endnote refs in `<w:r>`. */
export function parseSingleRunBody(
  runBody: string,
  style: DocxRunStyle,
  hyperlink: string | undefined,
  getCurrentRuns: () => DocxRun[],
  segments: ParagraphSegment[],
): void {
  const inlinePattern =
    /<w:(t|tab|br|cr|noBreakHyphen|footnoteReference|endnoteReference)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/w:\1>)/g;
  const textParts: string[] = [];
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
    );
    match = inlinePattern.exec(runBody);
  }
  appendRunText(textParts, style, hyperlink, getCurrentRuns());
}

export function stripAlternateContentFallbacks(xml: string): string {
  return xml.replace(
    /<mc:AlternateContent\b[^>]*>([\s\S]*?)<\/mc:AlternateContent>/g,
    (_full, inner: string) =>
      /<mc:Choice\b[^>]*>([\s\S]*?)<\/mc:Choice>/.exec(inner)?.[1] ??
      /<mc:Fallback\b[^>]*>([\s\S]*?)<\/mc:Fallback>/.exec(inner)?.[1] ??
      "",
  );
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
