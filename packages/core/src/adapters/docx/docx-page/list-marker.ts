import type { LayoutLine } from "../docx-layout-types.js";

/** Canvas font and color of a list marker: its own run style when the line carries one. */
export function listMarkerFont(line: LayoutLine): { font: string; color: string } {
  const style = line.listMarkerStyle;
  if (!style) {
    const size = line.runs[0]?.style.fontSize ?? 11;
    return { font: `400 ${size}px sans-serif`, color: "#111827" };
  }
  const slant = style.italic ? "italic " : "";
  const weight = style.bold ? 700 : 400;
  const family = /^(?:sans-serif|serif)$/i.test(style.fontFamily)
    ? style.fontFamily
    : `"${style.fontFamily}", sans-serif`;
  return { font: `${slant}${weight} ${style.fontSize}px ${family}`, color: style.color };
}
