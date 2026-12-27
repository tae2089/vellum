import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { resolveColorTag } from "./xlsx-colors.js";
import { isTruthyXmlAttr } from "./xlsx-cols.js";

const PX_PER_POINT = 96 / 72;
const DEFAULT_LINE_WEIGHT_PT = 0.75;

/** Settings shared by every sparkline of one `<x14:sparklineGroup>`. */
export interface XlsxSparklineStyle {
  color: string;
  /** Point colours; present only when the group turns the matching highlight on. */
  negativeColor?: string;
  markerColor?: string;
  firstColor?: string;
  lastColor?: string;
  highColor?: string;
  lowColor?: string;
  /** Colour of the horizontal axis; present only when the axis is displayed. */
  axisColor?: string;
  emptyCells: "gap" | "zero" | "span";
  rightToLeft: boolean;
  lineWidth: number;
  /** Fixed ends of the vertical axis. */
  manualMin?: number;
  manualMax?: number;
  /** The axis end is shared by the whole group. */
  sharedMin: boolean;
  sharedMax: boolean;
}

function numberAttr(header: string, name: string): number | undefined {
  const raw = getXmlAttr(header, name)?.trim();
  const value = raw ? Number(raw) : Number.NaN;
  return Number.isFinite(value) ? value : undefined;
}

/** A manual bound applies to `custom` axes; files that omit the axis type are read leniently. */
function manualBound(header: string, end: "Min" | "Max"): number | undefined {
  const axisType = getXmlAttr(header, end === "Min" ? "minAxisType" : "maxAxisType");
  if (axisType !== null && axisType !== "custom") return undefined;
  return numberAttr(header, `manual${end}`);
}

function emptyCellMode(header: string): XlsxSparklineStyle["emptyCells"] {
  const raw = getXmlAttr(header, "displayEmptyCellsAs");
  return raw === "gap" || raw === "span" ? raw : "zero";
}

export function parseSparklineStyle(
  grp: { header: string; body: string },
  themeSlots: string[],
): XlsxSparklineStyle {
  const { header, body } = grp;
  const colorOf = (tag: string) =>
    resolveColorTag(matchTagBlocks(body, tag)[0]?.header, themeSlots);
  const color = colorOf("colorSeries") ?? "#2563eb";
  const when = (attr: string, tag: string, fallback: string) =>
    isTruthyXmlAttr(getXmlAttr(header, attr)) ? (colorOf(tag) ?? fallback) : undefined;
  const weight = numberAttr(header, "lineWeight") ?? DEFAULT_LINE_WEIGHT_PT;
  return {
    color,
    negativeColor: when("negative", "colorNegative", "#dc2626"),
    markerColor: when("markers", "colorMarkers", color),
    firstColor: when("first", "colorFirst", color),
    lastColor: when("last", "colorLast", color),
    highColor: when("high", "colorHigh", color),
    lowColor: when("low", "colorLow", color),
    axisColor: when("displayXAxis", "colorAxis", "#000000"),
    emptyCells: emptyCellMode(header),
    rightToLeft: isTruthyXmlAttr(getXmlAttr(header, "rightToLeft")),
    lineWidth: (weight > 0 ? weight : DEFAULT_LINE_WEIGHT_PT) * PX_PER_POINT,
    manualMin: manualBound(header, "Min"),
    manualMax: manualBound(header, "Max"),
    sharedMin: getXmlAttr(header, "minAxisType") === "group",
    sharedMax: getXmlAttr(header, "maxAxisType") === "group",
  };
}
