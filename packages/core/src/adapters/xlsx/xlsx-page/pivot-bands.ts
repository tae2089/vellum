import { applyTint, DEFAULT_THEME_SLOTS } from "../xlsx-colors.js";
import type { XlsxBorderSide, XlsxTableStyleElements } from "../xlsx-types.js";
import { resolvePivotBody } from "./pivot-body-presets.js";

type Paint = (slot: number, tint?: number) => string;
type PivotBands = XlsxTableStyleElements;

const edge = (style: string, color: string): XlsxBorderSide => ({ style, color });

function lightBands(group: number, shade: number, paint: Paint): PivotBands {
  const neutral = shade === 0;
  const accent = paint(neutral ? 1 : shade + 3, neutral ? 0.5 : 0);
  const white = paint(0);
  const black = paint(1);
  const thin = edge("thin", accent);
  if (group === 0) {
    const borders = { top: thin, bottom: thin };
    return {
      headerRow: { color: black, bold: true, borders },
      totalRow: { color: black, fill: white, bold: true, borders },
    };
  }
  if (group === 1) {
    const medium = edge("medium", accent);
    const borders = { left: medium, right: medium, top: medium, bottom: medium };
    return {
      headerRow: { color: black, bold: true, borders },
      totalRow: { color: black, bold: true, borders },
    };
  }
  if (group === 2) {
    const fill = paint(neutral ? 0 : shade + 3, neutral ? -0.15 : 0.8);
    const rule = edge("thin", paint(neutral ? 0 : shade + 3, neutral ? -0.35 : 0.4));
    return {
      headerRow: { color: black, fill, bold: true, borders: { bottom: rule } },
      totalRow: { color: black, fill, bold: true, borders: { top: rule } },
    };
  }
  const style = { color: neutral ? black : paint(shade + 3, -0.25), bold: neutral };
  return {
    headerRow: { ...style, borders: { bottom: thin } },
    totalRow: { ...style, borders: { top: thin } },
  };
}

function mediumBands(group: number, shade: number, paint: Paint): PivotBands {
  const neutral = shade === 0;
  const slot = neutral ? 1 : shade + 3;
  const accent = paint(slot, neutral ? 0.5 : -0.25);
  const white = paint(0);
  const black = paint(1);
  if (group === 0) {
    return {
      headerRow: { color: white, fill: accent },
      totalRow: { color: black, bold: true, borders: { top: edge("double", accent) } },
    };
  }
  if (group === 1) {
    const top = edge("thin", neutral ? black : accent);
    const rule = edge("medium", accent);
    return {
      headerRow: {
        color: white,
        fill: paint(slot, neutral ? 0.5 : 0),
        bold: true,
        borders: { top: rule },
      },
      totalRow: { color: black, bold: true, borders: { top, bottom: rule } },
    };
  }
  if (group === 2) {
    const style = { fill: black, color: white };
    return { headerRow: style, totalRow: style };
  }
  return {
    headerRow: { color: accent, bold: true, borders: { bottom: edge("thin", white) } },
    totalRow: { color: accent, bold: true },
  };
}

function darkBands(group: number, shade: number, paint: Paint): PivotBands {
  const neutral = shade === 0;
  const slot = neutral ? 1 : shade + 3;
  const white = paint(0);
  if (group === 0) {
    const style = { fill: paint(slot, neutral ? 0.5 : -0.5), color: white, bold: true };
    return {
      headerRow: { ...style, borders: { bottom: edge("thin", neutral ? white : paint(slot)) } },
      totalRow: style,
    };
  }
  if (group < 3) {
    const style = { fill: paint(1, group === 1 ? 0.25 : 0), color: white, bold: true };
    return { headerRow: style, totalRow: style };
  }
  const line = edge("medium", white);
  return {
    headerRow: { fill: paint(slot, neutral ? 0.5 : -0.25), borders: { bottom: line } },
    totalRow: { color: white, bold: true, borders: { top: line } },
  };
}

/** Pivot header and grand-total band recipes use Excel's four sets of seven colors per family. */
export function resolvePivotBands(name: string, theme: readonly string[]): PivotBands | undefined {
  const match = /^PivotStyle(Light|Medium|Dark)([1-9]\d?)$/i.exec(name);
  const index = Number(match?.[2]) - 1;
  if (!match || index < 0 || index >= 28) return undefined;
  const paint: Paint = (slot, tint = 0) =>
    applyTint(theme[slot] ?? DEFAULT_THEME_SLOTS[slot] ?? "#000000", tint);
  const group = Math.floor(index / 7);
  const shade = index % 7;
  const family = match[1]?.toLowerCase();
  if (family === "light")
    return { ...resolvePivotBody(family, group, shade, paint), ...lightBands(group, shade, paint) };
  if (family === "medium")
    return {
      ...resolvePivotBody(family, group, shade, paint),
      ...mediumBands(group, shade, paint),
    };
  return { ...resolvePivotBody("dark", group, shade, paint), ...darkBands(group, shade, paint) };
}
