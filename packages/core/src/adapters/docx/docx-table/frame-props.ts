import type { DocxParagraphFrame } from "../docx-types.js";
import { getXmlAttr, matchTagBlocks, parseMeasure } from "../docx-xml.js";

const X_ALIGNS = ["left", "center", "right", "inside", "outside"] as const;
const Y_ALIGNS = ["top", "center", "bottom", "inside", "outside"] as const;

/**
 * `w:framePr` as a positioned frame. Without `w:w` the width is 0, for layout to
 * size from the text (#2927). Drop caps are read elsewhere.
 */
export function parseFrame(pPrXml: string): DocxParagraphFrame | undefined {
  const header = matchTagBlocks(pPrXml, "w:framePr")[0]?.header;
  if (!header) return;
  const pt = (attr: string, fallback = 0) => {
    const raw = parseMeasure(getXmlAttr(header, attr));
    return Number.isFinite(raw) ? raw / 20 : fallback;
  };
  const horizontal = getXmlAttr(header, "w:hAnchor");
  const vertical = getXmlAttr(header, "w:vAnchor");
  const xAlign = X_ALIGNS.find((value) => value === getXmlAttr(header, "w:xAlign"));
  const yAlign = Y_ALIGNS.find((value) => value === getXmlAttr(header, "w:yAlign"));
  return {
    width: Math.max(0, pt("w:w")),
    height: Math.max(0, pt("w:h")),
    x: pt("w:x"),
    y: pt("w:y"),
    horizontal: horizontal === "page" || horizontal === "text" ? horizontal : "margin",
    vertical: vertical === "page" || vertical === "margin" ? vertical : "text",
    horizontalSpace: Math.max(0, pt("w:hSpace", 6)),
    verticalSpace: Math.max(0, pt("w:vSpace", 4)),
    wrap: getXmlAttr(header, "w:wrap") !== "none",
    ...(xAlign ? { xAlign } : {}),
    ...(yAlign ? { yAlign } : {}),
  };
}
