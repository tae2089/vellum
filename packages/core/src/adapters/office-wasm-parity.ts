/**
 * Feature-gating detectors for OOXML streaming WASM parsers (#1181).
 * Any document/slide containing elements unsupported by the minimal Rust/WASM
 * streaming parser is routed deterministically to the full TypeScript parser so
 * output stays identical regardless of file size, browser, or WASM load timing.
 */

export const DOCX_UNSUPPORTED_FEATURE_RE =
  /<(?:w:ruby|w:pict|w:footnoteReference|w:endnoteReference|w:numPr|w:txbxContent|v:textbox|w:gridSpan|w:vMerge|w:gridCol|w:tcPr|w:trPr|w:tblStyle|w:tblPr|w:tblGrid|w:tblBorders|w:vanish|w:webHidden|w:highlight|w:vertAlign|w:shd|w:caps|w:smallCaps|w:dstrike|w:em|w:outline|w:position|w:bdr|w:charScale|w:rFonts|w:tabs|w:pBdr|w:keepNext|w:keepLines|w:contextualSpacing|w:suppressLineNumbers|w:textAlignment|w:bdo|w:dir|w:autoSpaceDE|w:autoSpaceDN|w:eastAsianLayout|w14:textFill|w14:glow|w:pageBreakBefore|w:framePr|w:ptab|w:sym|w:fldChar|w:instrText|w:fldSimple|m:f|m:rad|m:sSup|m:sSub|m:m|c:chart)\b/i;

const DOCX_UNSUPPORTED_ATTR_RE =
  /<w:hyperlink\b[^>]*\bw:anchor\s*=|<w:spacing\b[^>]*\bw:line(?:Rule)?\s*=|<w:ind\b[^>]*\bw:(?:right|end)\s*=/i;

// `ooxml_stream.rs` reads "off" as on and drops lengths written with a unit (#2990).
const DOCX_UNSUPPORTED_VALUE_RE =
  /<w:color\b[^>]*\bw:themeColor\b|<w:(?:b|i|u|strike)\b[^>]*\bw:val\s*=\s*["']off["']|<w:(?:sz|ind|spacing)\b[^>]*\bw:(?:val|left|start|firstLine|hanging|before|after)\s*=\s*["']\s*-?\d+(?:\.\d+)?(?:mm|cm|in|pt|pc|pi)\s*["']/i;

const DOCX_TABLE_RICH_CONTENT_RE = /<(?:w:drawing|w:hyperlink|w:pPr|w:rPr|w:tcPr|w:trPr)\b/i;

const DOCX_TABLE_OPEN_TEST_RE = /<w:tbl(?=[\s>/])/i;
const DOCX_TC_BLOCK_RE = /<w:tc(?=[\s>/])[^>]*>([\s\S]*?)<\/w:tc>/gi;
const DOCX_PARA_OPEN_RE = /<w:p(?=[\s>/])/gi;

function isWordBoundaryTag(xml: string, pos: number, tag: string): boolean {
  const next = xml[pos + tag.length];
  return (
    next === " " || next === "\t" || next === "\n" || next === "\r" || next === ">" || next === "/"
  );
}

function isSelfClosingStartTag(xml: string, start: number): boolean {
  const gt = xml.indexOf(">", start);
  return gt > start && xml[gt - 1] === "/";
}

function findNextTableTag(
  xml: string,
  cursor: number,
): { kind: "open" | "close"; pos: number } | null {
  const nextOpen = xml.indexOf("<w:tbl", cursor);
  const nextClose = xml.indexOf("</w:tbl>", cursor);
  if (nextOpen < 0 && nextClose < 0) return null;
  if (nextOpen >= 0 && (nextClose < 0 || nextOpen < nextClose)) {
    return { kind: "open", pos: nextOpen };
  }
  return { kind: "close", pos: nextClose };
}

function isRichTableSlice(slice: string): boolean {
  return DOCX_TABLE_RICH_CONTENT_RE.test(slice) || hasMultiParagraphDocxCell(slice);
}

function isRealTableOpen(xml: string, pos: number): boolean {
  return isWordBoundaryTag(xml, pos, "<w:tbl") && !isSelfClosingStartTag(xml, pos);
}

/**
 * Depth-aware scanner detecting nested `<w:tbl>`, multi-paragraph `<w:tc>` cells,
 * and rich elements inside any table body (avoiding premature `</w:tbl>` matches).
 */
export function hasRichDocxTableContent(xml: string): boolean {
  if (!DOCX_TABLE_OPEN_TEST_RE.test(xml)) return false;
  let depth = 0;
  let outerStart = -1;
  let tag = findNextTableTag(xml, 0);
  while (tag) {
    if (tag.kind === "open") {
      if (isRealTableOpen(xml, tag.pos)) {
        if (++depth >= 2) return true;
        outerStart = tag.pos;
      }
      tag = findNextTableTag(xml, tag.pos + 6);
      continue;
    }
    if (depth > 0 && --depth === 0 && outerStart >= 0) {
      if (isRichTableSlice(xml.slice(outerStart, tag.pos + 8))) return true;
      outerStart = -1;
    }
    tag = findNextTableTag(xml, tag.pos + 8);
  }
  return depth > 0 && outerStart >= 0 && isRichTableSlice(xml.slice(outerStart));
}

function hasMultiParagraphDocxCell(tableSlice: string): boolean {
  DOCX_TC_BLOCK_RE.lastIndex = 0;
  let match = DOCX_TC_BLOCK_RE.exec(tableSlice);
  while (match !== null) {
    const cellBody = match[1] ?? "";
    const paras = cellBody.match(DOCX_PARA_OPEN_RE);
    if (paras && paras.length >= 2) return true;
    match = DOCX_TC_BLOCK_RE.exec(tableSlice);
  }
  return false;
}

/**
 * Returns `true` when `bodyXml` uses any DOCX element unsupported by `ooxml_stream.rs`
 * (hidden text, rich run/paragraph props, anchors, line spacing, right indent, rich/merged/
 * multi-paragraph/nested tables, or styled runs/paragraphs when `hasStyles` is true).
 */
export function hasUnsupportedDocxWasmFeatures(bodyXml: string, hasStyles = false): boolean {
  if (/<w:(?:bidi|bidiVisual)\b/i.test(bodyXml)) return true;
  if (bodyXml.includes("<w:bookmarkStart")) return true;
  if (DOCX_UNSUPPORTED_FEATURE_RE.test(bodyXml)) return true;
  if (DOCX_UNSUPPORTED_ATTR_RE.test(bodyXml)) return true;
  if (DOCX_UNSUPPORTED_VALUE_RE.test(bodyXml)) return true;
  if (/<wp:(?:inline|anchor)\b/.test(bodyXml) || hasRichDocxTableContent(bodyXml)) return true;
  if (hasStyles && /<(?:w:pStyle|w:rStyle)\b/i.test(bodyXml)) return true;
  if (
    bodyXml.includes("<pic:pic") &&
    /<a:(?:xfrm|ln|srcRect|grayscl|alphaModFix|hlinkClick)\b/.test(bodyXml)
  )
    return true;
  return false;
}

// Route slides using features unsupported by the minimal streaming WASM parser
// straight to the full TS parser so <64KB and >=64KB render identically (#1179, #1181, #1546, #1562-#1566).
export const PPTX_UNSUPPORTED_FEATURE_RE =
  /<(?:c:chart|p:ph|a:grayscl|a:duotone|a:lum|a:br|a:tab|a:fld|a:hlinkClick|a:hlinkHover|a:pPr|a:bodyPr|a:buChar|a:buAutoNum|a:tbl|a:gridSpan|a:rowSpan|a:vMerge|a:hMerge|a:schemeClr|a:solidFill|a:gradFill|a:pattFill|a:noFill|a:prstDash|a:prstGeom|a:rPr|a:headEnd|a:tailEnd|a:extLst)\b|\b(?:hidden|flipH|flipV)\s*=\s*["'](?:1|true)["']|\b(?:algn|rot)\s*=|\br:link\s*=|<a:p\b[^>]*>\s*(?:<a:endParaRPr[^>]*\/>)?\s*<\/a:p>/i;

export function hasUnsupportedPptxWasmFeatures(slideXml: string): boolean {
  return PPTX_UNSUPPORTED_FEATURE_RE.test(slideXml);
}
