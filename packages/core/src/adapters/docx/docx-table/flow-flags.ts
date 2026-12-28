import { parseDropCap } from "../docx-style-props.js";
import type { DocxParagraph, DocxStyleDef } from "../docx-types.js";
import { getXmlAttr, matchTagBlocks, readToggle } from "../docx-xml.js";
import { parseFrame } from "./frame-props.js";

/** `w:autoSpaceDE`/`DN`: space between East Asian text and Latin text or digits. */
export interface AutoSpaceFlags {
  autoSpaceDE?: boolean;
  autoSpaceDN?: boolean;
}

const TEXT_ALIGNMENTS = ["top", "center", "bottom", "baseline", "auto"] as const;

function parseTextAlignment(pPrXml: string): DocxParagraph["textAlignment"] {
  const header = matchTagBlocks(pPrXml, "w:textAlignment")[0]?.header ?? "";
  const value = getXmlAttr(header, "w:val");
  return TEXT_ALIGNMENTS.find((name) => name === value);
}

/** `w:wordWrap` and `w:widowControl`, on by default: only a stated value is kept (#3722). */
function lineBreaking(pPrXml: string, styleDef?: DocxStyleDef) {
  const wordWrap = readToggle(pPrXml, "w:wordWrap") ?? styleDef?.wordWrap;
  const widowControl = readToggle(pPrXml, "w:widowControl") ?? styleDef?.widowControl;
  return {
    ...(wordWrap !== undefined ? { wordWrap } : {}),
    ...(widowControl !== undefined ? { widowControl } : {}),
  };
}

/** Parses style-inheritable flow flags (`wordWrap`, `widowControl`, `pageBreakBefore`, `keepNext`, `keepLines`, `contextualSpacing`). */
export function parseParaFlowFlags(
  pPrXml: string,
  styleDef?: DocxStyleDef,
): {
  pageBreakBefore?: boolean;
  keepNext?: boolean;
  keepLines?: boolean;
  contextualSpacing?: boolean;
  suppressLineNumbers?: boolean;
  textAlignment?: DocxParagraph["textAlignment"];
  frame?: DocxParagraph["frame"];
  wordWrap?: boolean;
  widowControl?: boolean;
} & AutoSpaceFlags {
  const textAlignment = parseTextAlignment(pPrXml) ?? styleDef?.textAlignment;
  const sl = readToggle(pPrXml, "w:suppressLineNumbers") ?? styleDef?.suppressLineNumbers;
  const frame = parseDropCap(pPrXml) ? undefined : parseFrame(pPrXml);
  const pb = readToggle(pPrXml, "w:pageBreakBefore") ?? styleDef?.pageBreakBefore;
  const kn = readToggle(pPrXml, "w:keepNext") ?? styleDef?.keepNext;
  const kl = readToggle(pPrXml, "w:keepLines") ?? styleDef?.keepLines;
  const cs = readToggle(pPrXml, "w:contextualSpacing") ?? styleDef?.contextualSpacing;
  const de = readToggle(pPrXml, "w:autoSpaceDE") ?? styleDef?.autoSpaceDE;
  const dn = readToggle(pPrXml, "w:autoSpaceDN") ?? styleDef?.autoSpaceDN;
  return {
    // Both values are kept: the default is on, so an explicit false matters (#2548).
    ...(de !== undefined ? { autoSpaceDE: de } : {}),
    ...(dn !== undefined ? { autoSpaceDN: dn } : {}),
    ...lineBreaking(pPrXml, styleDef),
    ...(frame ? { frame } : {}),
    ...(textAlignment ? { textAlignment } : {}),
    ...(pb ? { pageBreakBefore: true } : {}),
    ...(kn ? { keepNext: true } : {}),
    ...(kl ? { keepLines: true } : {}),
    ...(cs ? { contextualSpacing: true } : {}),
    // Kept when false, so a derived style can turn line numbers back on.
    ...(sl !== undefined ? { suppressLineNumbers: sl } : {}),
  };
}
