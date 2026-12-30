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
const OFFICE_THEME = parseThemeColors(`<a:clrScheme>${OFFICE_SCHEME}</a:clrScheme>`);

type Theme = ReturnType<typeof parseThemeColors>;

const color = (xml: string, theme: Theme) => resolveDrawingColor(xml, theme)?.toLowerCase();

/** A `wps:style` reference with `idx="0"` paints nothing. */
function reference(style: string, tag: string, theme: Theme): string | undefined {
  const ref = matchTagBlocks(style, tag)[0];
  return ref && getXmlAttr(ref.header, "idx") !== "0" ? color(ref.body, theme) : undefined;
}

function own(xml: string, theme: Theme): { none: boolean; color?: string } {
  const solid = matchTagBlocks(xml, "a:solidFill")[0];
  return {
    none: /<a:noFill\b/.test(xml),
    ...(solid ? { color: color(solid.full, theme) } : {}),
  };
}

/** Fill, outline and text colors of a shape: its own `spPr` first, then `wps:style` (#2555). */
export function shapeColors(spPr: string, wsp: string, theme: Theme = OFFICE_THEME) {
  const line = matchTagBlocks(spPr, "a:ln")[0];
  const area = own(line ? spPr.replace(line.full, "") : spPr, theme);
  const edge = own(line?.body ?? "", theme);
  const style = matchTagBlocks(wsp, "wps:style")[0]?.body ?? "";
  const gradient = /<a:(?:gradFill|blipFill|pattFill)\b/.test(spPr);
  const fill =
    area.color ?? (area.none || gradient ? undefined : reference(style, "a:fillRef", theme));
  const stroke = edge.color ?? (edge.none ? undefined : reference(style, "a:lnRef", theme));
  const font = matchTagBlocks(style, "a:fontRef")[0];
  const text = font ? color(font.body, theme) : undefined;
  return { fill, stroke, text };
}

/** What a shape block keeps to be recolored once the document theme is known. */
export interface ThemedShape {
  themeSource?: { spPr: string; wsp: string };
  fill?: string;
  stroke?: string;
  textbox?: {
    paragraphs: Array<{
      runs: Array<{ style: { color: string; colorSource?: "auto" | "explicit" | "shape" } }>;
    }>;
  };
}

function recolor(shape: ThemedShape, theme: Theme) {
  const { spPr = "", wsp = "" } = shape.themeSource ?? {};
  const before = shapeColors(spPr, wsp);
  const after = shapeColors(spPr, wsp, theme);
  shape.fill = after.fill;
  shape.stroke = after.stroke;
  if (!before.text || !after.text) return;
  for (const run of shape.textbox?.paragraphs.flatMap((p) => p.runs) ?? [])
    if (run.style.colorSource === "shape" && run.style.color === before.text) {
      run.style.color = after.text;
    }
}

/** Recolors every shape below `blocks` with the colors of `theme1.xml` (#2555). */
export function themeShapes(blocks: unknown, themeXml: string): void {
  const theme = parseThemeColors(themeXml);
  const visit = (value: unknown) => {
    if (!value || typeof value !== "object" || ArrayBuffer.isView(value)) return;
    if ((value as ThemedShape).themeSource) recolor(value as ThemedShape, theme);
    for (const child of Object.values(value)) visit(child);
  };
  visit(blocks);
}
