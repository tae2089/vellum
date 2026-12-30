import { parseKerning } from "../docx-para/kerning.js";
import { applyExtraRunProps } from "../docx-style-props.js";
import { DEFAULT_RUN_STYLE, type DocxRunStyle, type DocxStyleDef } from "../docx-types.js";
import {
  getXmlAttr,
  matchTagBlocks,
  normalizeHexColor,
  parseMeasure,
  readTwipsAttr,
  resolveToggle,
} from "../docx-xml.js";
import { scriptView } from "./complex-script.js";

function resolveVertAlign(
  rPrXml: string,
  inherited: DocxRunStyle["vertAlign"],
): DocxRunStyle["vertAlign"] {
  const vaBlock = matchTagBlocks(rPrXml, "w:vertAlign")[0];
  const vaRaw = vaBlock ? getXmlAttr(vaBlock.header, "w:val")?.toLowerCase() : null;
  if (vaRaw === "superscript" || vaRaw === "subscript") return vaRaw;
  if (vaRaw === "baseline") return undefined;
  return inherited;
}

function resolveRunFonts(
  rPrXml: string,
  styleDef?: DocxStyleDef,
): Pick<DocxRunStyle, "fontFamily" | "eastAsiaFontFamily" | "hAnsiFontFamily"> {
  const header = matchTagBlocks(rPrXml, "w:rFonts")[0]?.header ?? "";
  const fontFamily =
    (getXmlAttr(header, "w:ascii") ?? getXmlAttr(header, "w:hAnsi")) ||
    styleDef?.fontFamily ||
    DEFAULT_RUN_STYLE.fontFamily;
  const eastAsia = getXmlAttr(header, "w:eastAsia") || styleDef?.eastAsiaFontFamily;
  // The slot is inherited on its own; where it names the run's font, there is one font (#3721).
  const hAnsi = getXmlAttr(header, "w:hAnsi") || styleDef?.hAnsiFontFamily;
  return {
    fontFamily,
    ...(hAnsi && hAnsi !== fontFamily ? { hAnsiFontFamily: hAnsi } : {}),
    ...(eastAsia && eastAsia !== fontFamily ? { eastAsiaFontFamily: eastAsia } : {}),
  };
}

function resolveRunColor(
  raw: string | null,
  inherited: DocxStyleDef | undefined,
  fill: Pick<DocxRunStyle, "textFillColor" | "textGradient">,
): Pick<DocxRunStyle, "color" | "colorSource"> {
  const defaultColor = DEFAULT_RUN_STYLE.color;
  const direct = fill.textFillColor?.slice(0, 7) ?? normalizeHexColor(raw);
  if (direct)
    return direct === defaultColor ? { color: direct, colorSource: "explicit" } : { color: direct };
  const automatic = raw?.toLowerCase() === "auto" && inherited?.colorSource !== "shape";
  const color = (automatic ? undefined : inherited?.color) ?? defaultColor;
  const colorSource =
    inherited?.colorSource === "shape"
      ? "shape"
      : color === defaultColor &&
          (fill.textGradient || (!automatic && inherited?.colorSource === "explicit"))
        ? "explicit"
        : undefined;
  return { color, ...(colorSource ? { colorSource } : {}) };
}

export function parseRunStyle(runProps: string, inherited?: DocxStyleDef): DocxRunStyle {
  const { rPr: rPrXml, style: styleDef } = scriptView(runProps, inherited);
  const szRaw = getXmlAttr(matchTagBlocks(rPrXml, "w:sz")[0]?.header ?? "", "w:val");
  const parsedSize = parseMeasure(szRaw, 2) / 2;
  const colorRaw = getXmlAttr(matchTagBlocks(rPrXml, "w:color")[0]?.header ?? "", "w:val");
  const vertAlign = resolveVertAlign(rPrXml, styleDef?.vertAlign);
  const caps = resolveToggle(rPrXml, "w:caps", Boolean(styleDef?.caps));
  const smallCaps = resolveToggle(rPrXml, "w:smallCaps", Boolean(styleDef?.smallCaps));
  const extra = applyExtraRunProps(rPrXml, styleDef);
  const fit = readTwipsAttr(rPrXml, "w:fitText", "w:val", 0);
  return {
    ...extra,
    ...(styleDef?.kernFromPt !== undefined ? { kernFromPt: styleDef.kernFromPt } : {}),
    ...parseKerning(rPrXml),
    ...(fit > 0 && fit <= 1584 ? { fitWidthPt: fit } : {}),
    bold: resolveToggle(rPrXml, "w:b", Boolean(styleDef?.bold)),
    italic: resolveToggle(rPrXml, "w:i", Boolean(styleDef?.italic)),
    underline: extra.underline ?? Boolean(styleDef?.underline),
    strike: extra.strike ?? Boolean(styleDef?.strike),
    fontSize:
      Number.isFinite(parsedSize) && parsedSize > 0
        ? parsedSize
        : (styleDef?.fontSize ?? DEFAULT_RUN_STYLE.fontSize),
    ...resolveRunColor(colorRaw, styleDef, extra),
    highlight: extra.highlight ?? null,
    ...resolveRunFonts(rPrXml, styleDef),
    ...(vertAlign ? { vertAlign } : {}),
    ...(caps ? { caps: true } : {}),
    ...(smallCaps ? { smallCaps: true } : {}),
  };
}
