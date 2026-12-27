import { applyTint, DEFAULT_THEME_SLOTS } from "./xlsx-colors.js";
import type {
  XlsxBorderSide,
  XlsxTableElementFormat,
  XlsxTableStyle,
  XlsxTableStyleElements,
} from "./xlsx-types.js";

/**
 * Built-in table styles as defined by the ECMA-376 `presetTableStyles.xml`: colours are theme slots
 * plus a tint, so every look follows the workbook theme.
 */

/** `[theme slot, tint]`; slot 0 is lt1, 1 is dk1, 4-9 are accent1-6. */
type Shade = readonly [slot: number, tint?: number];
type Paint = (shade: Shade) => string;

const LIGHT: Shade = [0];
const DARK: Shade = [1];
const GRAY: Shade = [0, -0.15];
const DEEP_GRAY: Shade = [0, -0.35];

const tinted = (accent: number, tint: number): Shade => [accent, tint];

function side(style: string, color: string): XlsxBorderSide {
  return { style, color };
}

function stripes(format: XlsxTableElementFormat): XlsxTableStyleElements {
  return { firstRowStripe: format, firstColumnStripe: format };
}

function edgeColumns(format: XlsxTableElementFormat): XlsxTableStyleElements {
  return { firstColumn: format, lastColumn: format };
}

function boxed(line: XlsxBorderSide) {
  return { left: line, right: line, top: line, bottom: line };
}

/** Light1-7: no fills except stripes, ruled above and below. */
function openLight(paint: Paint, text: Shade, rule: Shade, stripe: Shade): XlsxTableStyleElements {
  const color = paint(text);
  const line = side("thin", paint(rule));
  return {
    wholeTable: { color, borders: { top: line, bottom: line } },
    headerRow: { bold: true, color, borders: { bottom: line } },
    totalRow: { bold: true, color, borders: { top: line } },
    ...edgeColumns({ bold: true, color }),
    ...stripes({ fill: paint(stripe) }),
  };
}

/** Light8-14: filled header, outlined body, stripes drawn as rules instead of fills. */
function outlinedLight(paint: Paint, main: Shade): XlsxTableStyleElements {
  const color = paint(DARK);
  const line = side("thin", paint(main));
  const rowRule = { borders: { top: line } };
  const colRule = { borders: { left: line } };
  return {
    wholeTable: { color, borders: boxed(line) },
    headerRow: { bold: true, color: paint(LIGHT), fill: paint(main) },
    totalRow: { bold: true, color, borders: { top: side("double", paint(main)) } },
    ...edgeColumns({ bold: true, color }),
    firstRowStripe: rowRule,
    secondRowStripe: rowRule,
    firstColumnStripe: colRule,
    secondColumnStripe: colRule,
  };
}

/** Light15-21: full grid with an unfilled header. */
function griddedLight(paint: Paint, main: Shade, stripe: Shade): XlsxTableStyleElements {
  const color = paint(DARK);
  const line = side("thin", paint(main));
  return {
    wholeTable: { color, borders: { ...boxed(line), vertical: line, horizontal: line } },
    headerRow: { bold: true, color, borders: { bottom: side("medium", paint(main)) } },
    totalRow: { bold: true, color, borders: { top: side("double", paint(main)) } },
    ...edgeColumns({ bold: true, color }),
    ...stripes({ fill: paint(stripe) }),
  };
}

/** Medium1-7: filled header, row rules. */
function ruledMedium(
  paint: Paint,
  main: Shade,
  rule: Shade,
  stripe: Shade,
): XlsxTableStyleElements {
  const color = paint(DARK);
  const line = side("thin", paint(rule));
  return {
    wholeTable: { color, borders: { ...boxed(line), horizontal: line } },
    headerRow: { bold: true, color: paint(LIGHT), fill: paint(main) },
    totalRow: { bold: true, color, borders: { top: side("double", paint(main)) } },
    ...edgeColumns({ bold: true, color }),
    ...stripes({ fill: paint(stripe) }),
  };
}

/** Medium8-14: tinted body separated by background-coloured lines. */
function blockMedium(
  paint: Paint,
  main: Shade,
  body: Shade,
  stripe: Shade,
): XlsxTableStyleElements {
  const white = paint(LIGHT);
  const line = side("thin", white);
  const strong = { bold: true, color: white, fill: paint(main) };
  return {
    wholeTable: {
      color: paint(DARK),
      fill: paint(body),
      borders: { vertical: line, horizontal: line },
    },
    headerRow: { ...strong, borders: { bottom: side("thick", white) } },
    totalRow: { ...strong, borders: { top: side("thick", white) } },
    ...edgeColumns(strong),
    ...stripes({ fill: paint(stripe) }),
  };
}

/** Medium15-21: heavy rules above and below, filled header and edge columns. */
function framedMedium(paint: Paint, main: Shade, gridded: boolean): XlsxTableStyleElements {
  const dark = paint(DARK);
  const heavy = side("medium", dark);
  const line = side("thin", dark);
  const strong = { bold: true, color: paint(LIGHT), fill: paint(main) };
  const inner = gridded ? { left: line, right: line, vertical: line, horizontal: line } : {};
  return {
    wholeTable: { color: dark, borders: { ...inner, top: heavy, bottom: heavy } },
    headerRow: { ...strong, borders: { bottom: heavy } },
    totalRow: { borders: { top: side("double", dark) } },
    ...edgeColumns(strong),
    ...stripes({ fill: paint(GRAY) }),
  };
}

/** Medium22-28: tinted body with a full grid and an unfilled header. */
function griddedMedium(
  paint: Paint,
  shades: { body: Shade; rule: Shade; total: Shade; stripe: Shade },
): XlsxTableStyleElements {
  const color = paint(DARK);
  const line = side("thin", paint(shades.rule));
  return {
    wholeTable: {
      color,
      fill: paint(shades.body),
      borders: { ...boxed(line), vertical: line, horizontal: line },
    },
    headerRow: { bold: true, color },
    totalRow: { bold: true, color, borders: { top: side("medium", paint(shades.total)) } },
    ...edgeColumns({ bold: true, color }),
    ...stripes({ fill: paint(shades.stripe) }),
  };
}

/** Dark1-7: saturated body with light text. */
function solidDark(paint: Paint, body: Shade, total: Shade, accent: Shade): XlsxTableStyleElements {
  const color = paint(LIGHT);
  const line = side("medium", color);
  const edge = { bold: true, color, fill: paint(accent) };
  return {
    wholeTable: { color, fill: paint(body) },
    headerRow: { bold: true, color, fill: paint(DARK), borders: { bottom: line } },
    totalRow: { bold: true, color, fill: paint(total), borders: { top: line } },
    firstColumn: { ...edge, borders: { right: line } },
    lastColumn: { ...edge, borders: { left: line } },
    ...stripes({ fill: paint(accent) }),
  };
}

/** Dark8-11: tinted body under a contrasting header. */
function tintedDark(
  paint: Paint,
  header: Shade,
  body: Shade,
  stripe: Shade,
): XlsxTableStyleElements {
  const strong = { bold: true, color: paint(DARK) };
  return {
    wholeTable: { fill: paint(body) },
    headerRow: { color: paint(LIGHT), fill: paint(header) },
    totalRow: { ...strong, borders: { top: side("double", paint(DARK)) } },
    ...edgeColumns(strong),
    ...stripes({ fill: paint(stripe) }),
  };
}

/** Each run of seven styles is a neutral one followed by accents 1-6. */
function accentSlot(n: number): number | undefined {
  const step = (n - 1) % 7;
  return step === 0 ? undefined : step + 3;
}

function lightPreset(n: number, paint: Paint): XlsxTableStyleElements | undefined {
  if (n > 21) return undefined;
  const accent = accentSlot(n);
  const plain = accent === undefined;
  if (n <= 7) {
    return plain
      ? openLight(paint, DARK, DARK, GRAY)
      : openLight(paint, tinted(accent, -0.25), [accent], tinted(accent, 0.8));
  }
  const main: Shade = plain ? DARK : [accent];
  if (n <= 14) return outlinedLight(paint, main);
  return griddedLight(paint, main, plain ? GRAY : tinted(accent, 0.8));
}

function mediumPreset(n: number, paint: Paint): XlsxTableStyleElements | undefined {
  if (n > 28) return undefined;
  const accent = accentSlot(n);
  const plain = accent === undefined;
  const main: Shade = plain ? DARK : [accent];
  const body = plain ? GRAY : tinted(accent, 0.8);
  const deep = plain ? DEEP_GRAY : tinted(accent, 0.6);
  const rule = plain ? DARK : tinted(accent, 0.4);
  if (n <= 7) return ruledMedium(paint, main, rule, body);
  if (n <= 14) return blockMedium(paint, main, body, deep);
  if (n <= 21) return framedMedium(paint, main, plain);
  return griddedMedium(paint, { body, rule, total: main, stripe: deep });
}

function darkPreset(n: number, paint: Paint): XlsxTableStyleElements | undefined {
  if (n > 11) return undefined;
  if (n === 1) return solidDark(paint, [1, 0.45], [1, 0.15], [1, 0.25]);
  if (n <= 7) {
    const accent = n + 2;
    return solidDark(paint, [accent], tinted(accent, -0.5), tinted(accent, -0.25));
  }
  if (n === 8) return tintedDark(paint, DARK, GRAY, DEEP_GRAY);
  // Dark9-11 pair accents: 1 under 2, 3 under 4, 5 under 6.
  const accent = 4 + (n - 9) * 2;
  return tintedDark(paint, [accent + 1], tinted(accent, 0.8), tinted(accent, 0.6));
}

/** Resolves `TableStyleLight1-21`, `TableStyleMedium1-28` and `TableStyleDark1-11`. */
export function resolvePresetTableStyle(
  name: string,
  themeSlots: readonly string[],
): XlsxTableStyle | undefined {
  const match = /^TableStyle(Light|Medium|Dark)([1-9]\d?)$/i.exec(name);
  if (!match?.[1] || !match[2]) return undefined;
  const paint: Paint = ([slot, tint = 0]) =>
    applyTint(themeSlots[slot] ?? DEFAULT_THEME_SLOTS[slot] ?? "#000000", tint);
  const family = match[1].toLowerCase();
  const n = Number.parseInt(match[2], 10);
  const presets = { light: lightPreset, medium: mediumPreset, dark: darkPreset };
  const elements = presets[family as keyof typeof presets](n, paint);
  return elements ? { elements } : undefined;
}
