import { CHART_PALETTE } from "../office-chart-legend.js";
import { linearToSrgb, srgbToLinear } from "../pptx/pptx-shape/linear-color.js";

export function toneChartColor(rgb: string, amount: number): string {
  if (!/^#[0-9a-f]{6}$/i.test(rgb)) return rgb;
  const strength = Math.abs(amount);
  const channels = [1, 3, 5].map((start) => {
    const sample = Number.parseInt(rgb.slice(start, start + 2), 16) / 255;
    const converted = srgbToLinear(sample) * (1 - strength) + (amount > 0 ? strength : 0);
    return Math.round(linearToSrgb(converted) * 255)
      .toString(16)
      .padStart(2, "0");
  });
  return `#${channels.join("")}`;
}

function schemeAccent(index: number, theme: ReadonlyMap<string, string>): string {
  const slot = index % CHART_PALETTE.length;
  return theme.get(`accent${slot + 1}`) ?? CHART_PALETTE[slot] ?? "#2563eb";
}

/** The default chart-space background groups; explicit chart fills are resolved separately. */
export function builtInChartSurface(
  style: number,
  theme: ReadonlyMap<string, string>,
): { background: string; foreground?: string } {
  if (style >= 41)
    return { background: theme.get("dk1") ?? "#101010", foreground: theme.get("lt1") ?? "#ffffff" };
  return { background: theme.get(style >= 33 ? "lt1" : "bg1") ?? theme.get("lt1") ?? "#ffffff" };
}

/** The legacy 2D plot styles that differ from the containing chart space. */
export function builtInPlotBackground(
  style: number,
  theme: ReadonlyMap<string, string>,
): string | undefined {
  const dark = theme.get("dk1") ?? (style >= 41 ? "#101010" : "#000000");
  if (style >= 41 && style <= 48) return toneChartColor(dark, 0.05);
  if (style === 33 || style === 34) return toneChartColor(dark, 0.8);
  if (style >= 35 && style <= 40) return toneChartColor(schemeAccent(style - 35, theme), 0.8);
  return undefined;
}

/** Office's legacy built-in styles repeat six groups of eight colored palettes. */
export function builtInChartPalette(
  style: number,
  count: number,
  theme: ReadonlyMap<string, string>,
): string[] {
  const family = (style - 1) % 8;
  if (family === 0 || style === 42) {
    const base = theme.get("dk1") ?? "#000000";
    const tones =
      style >= 41 ? [0.05, 0.55, 0.78, 0.15, 0.7, 0.3] : [0.885, 0.55, 0.78, 0.925, 0.7, 0.3];
    return Array.from({ length: count }, (_, i) =>
      toneChartColor(base, tones[i % tones.length] ?? 0),
    );
  }
  const multi = family === 1;
  const patternLength = multi ? 6 : 1;
  const cycles = Math.ceil(count / patternLength);
  return Array.from({ length: count }, (_, i) => {
    const base = schemeAccent(multi ? i : family - 2, theme);
    const cycle = Math.floor(i / patternLength);
    const tone = (1.4 * (cycle + 1)) / (cycles + 1) - 0.7;
    return toneChartColor(base, tone);
  });
}
