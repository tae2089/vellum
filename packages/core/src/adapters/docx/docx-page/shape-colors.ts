import { parseThemeColors, resolveDrawingColor } from "../../pptx/pptx-theme.js";
import { getXmlAttr, matchTagBlocks } from "../docx-xml.js";

// The document theme is not read here: these are the default Office colors.
const OFFICE_SCHEME = Object.entries({
  dk1: "000000",
  lt1: "FFFFFF",
  dk2: "44546A",
  lt2: "E7E6E6",
  accent1: "4472C4",
  accent2: "ED7D31",
  accent3: "A5A5A5",
  accent4: "FFC000",
  accent5: "5B9BD5",
  accent6: "70AD47",
  hlink: "0563C1",
  folHlink: "954F72",
})
  .map(([slot, hex]) => `<a:${slot}><a:srgbClr val="${hex}"/></a:${slot}>`)
  .join("");
const theme = parseThemeColors(`<a:clrScheme>${OFFICE_SCHEME}</a:clrScheme>`);

const color = (xml: string) => resolveDrawingColor(xml, theme)?.toLowerCase();

/** A `wps:style` reference with `idx="0"` paints nothing. */
function reference(style: string, tag: string): string | undefined {
  const ref = matchTagBlocks(style, tag)[0];
  return ref && getXmlAttr(ref.header, "idx") !== "0" ? color(ref.body) : undefined;
}

function own(xml: string): { none: boolean; color?: string } {
  const solid = matchTagBlocks(xml, "a:solidFill")[0];
  return {
    none: /<a:noFill\b/.test(xml),
    ...(solid ? { color: color(solid.full) } : {}),
  };
}

/** Fill, outline and text colors of a shape: its own `spPr` first, then `wps:style` (#2555). */
export function shapeColors(spPr: string, wsp: string) {
  const line = matchTagBlocks(spPr, "a:ln")[0];
  const area = own(line ? spPr.replace(line.full, "") : spPr);
  const edge = own(line?.body ?? "");
  const style = matchTagBlocks(wsp, "wps:style")[0]?.body ?? "";
  const gradient = /<a:(?:gradFill|blipFill|pattFill)\b/.test(spPr);
  const fill = area.color ?? (area.none || gradient ? undefined : reference(style, "a:fillRef"));
  const stroke = edge.color ?? (edge.none ? undefined : reference(style, "a:lnRef"));
  const font = matchTagBlocks(style, "a:fontRef")[0];
  const text = font ? color(font.body) : undefined;
  return { fill, stroke, text };
}
