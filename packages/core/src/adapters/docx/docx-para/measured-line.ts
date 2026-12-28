import { getMeasureContext } from "../docx-metrics.js";
import { computeDocxLineHeight } from "../docx-style-props.js";
import type { DocxLineSpacing, DocxRunStyle } from "../docx-types.js";
import type { PositionedRun } from "../docx-wrap.js";

type FontMetrics = { ascent: number; descent: number };
const cache = new Map<string, FontMetrics | null>();
const sample = "HgWmn123";
const GENERIC_FAMILY = /^(?:sans-serif|serif|monospace|system-ui|cursive|fantasy)$/i;

function readNamedFont(family: string, weight: number, slant: string): FontMetrics | null {
  const ctx = getMeasureContext();
  if (!ctx) return null;
  const basic = `${slant} ${weight} 100px`;
  ctx.font = `${basic} sans-serif`;
  const fallback = ctx.measureText(sample);
  const escaped = family.replace(/(["\\])/g, "\\$1");
  ctx.font = `${basic} "${escaped}", sans-serif`;
  const chosen = ctx.measureText(sample);
  const asc = chosen.fontBoundingBoxAscent;
  const desc = chosen.fontBoundingBoxDescent;
  const height = asc + desc;
  if (!Number.isFinite(height) || asc <= 0 || desc < 0 || height < 70 || height > 250) return null;
  if (
    fallback.width === chosen.width &&
    fallback.fontBoundingBoxAscent === asc &&
    fallback.fontBoundingBoxDescent === desc
  )
    return null;
  return { ascent: asc / 100, descent: desc / 100 };
}

function fontMetrics(style: DocxRunStyle): FontMetrics | null {
  const { fontFamily, bold, italic } = style;
  if (!style.measureLineFont || GENERIC_FAMILY.test(fontFamily)) return null;
  const key = `${bold}:${italic}:${fontFamily}`;
  const previous = cache.get(key);
  if (previous !== undefined) return previous;
  const measured = readNamedFont(fontFamily, bold ? 700 : 400, italic ? "italic" : "normal");
  if (cache.size >= 256) cache.clear();
  cache.set(key, measured);
  return measured;
}

function plainNamedFont(style: DocxRunStyle): boolean {
  return Boolean(
    style.measureLineFont &&
      !style.ruby &&
      !style.inline &&
      !style.eastAsianLayout &&
      !style.math &&
      !style.positionPt &&
      !style.vertAlign,
  );
}

/** Conservative first step: measured metrics only for ordinary lines with known, explicit fonts. */
export function docxMeasuredLine(
  runs: PositionedRun[],
  maxFont: number,
  spacing?: DocxLineSpacing,
): { height: number; baseline?: number } {
  const fallback = { height: computeDocxLineHeight(maxFont, spacing) };
  if (spacing?.rule === "exact" || !runs.length || runs.some(({ style }) => !plainNamedFont(style)))
    return fallback;
  let ascent = 0;
  let descent = 0;
  for (const { style } of runs) {
    const metrics = fontMetrics(style);
    if (!metrics) return fallback;
    ascent = Math.max(ascent, metrics.ascent * style.fontSize);
    descent = Math.max(descent, metrics.descent * style.fontSize);
  }
  const base = ascent + descent;
  const height =
    spacing?.rule === "atLeast"
      ? Math.max(base, spacing.line / 20)
      : base * ((spacing?.line ?? 240) / 240);
  return { height, baseline: ascent };
}
