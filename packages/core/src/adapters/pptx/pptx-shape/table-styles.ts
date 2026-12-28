import { blendColors } from "../pptx-color-utils.js";
import { getDefinedThemeColor, type PptxThemeColors, parseThemeColors } from "../pptx-theme.js";
import { builtinTableStyles, type TableStyleFamily } from "./table-style-ids.js";

export interface PptxTablePalette {
  headerFill: string;
  headerText: string;
  bandFill: string;
  defaultFill: string;
  borderColor: string;
  borderMode?: "grid" | "outline" | "row-grid" | "horizontal-outline" | "none";
  headerRule?: string;
  footerRule?: string;
  columnRule?: string;
  headerBold?: boolean;
  bodyText?: string;
  tableFill?: string;
  footerFill?: string;
  columnFill?: string;
}

const BUILTIN_TABLE_PALETTES = new Map<string, PptxTablePalette & { accent: string }>([
  // Medium Style 2 - Accent 1
  [
    "{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}",
    {
      accent: "accent1",
      headerFill: "#2563eb",
      headerText: "#ffffff",
      bandFill: "#dbeafe",
      defaultFill: "#eff6ff",
      borderColor: "#ffffff",
    },
  ],
  // Medium Style 2 - Accent 2
  [
    "{21E4AEA4-8DFA-4A89-87EB-49C32662AFE0}",
    {
      accent: "accent2",
      headerFill: "#ea580c",
      headerText: "#ffffff",
      bandFill: "#ffedd5",
      defaultFill: "#fff7ed",
      borderColor: "#ffffff",
    },
  ],
  // Medium Style 2 - Accent 3
  [
    "{F5AB1C69-6EDB-4FF4-983F-18BD219EF322}",
    {
      accent: "accent3",
      headerFill: "#64748b",
      headerText: "#ffffff",
      bandFill: "#e2e8f0",
      defaultFill: "#f8fafc",
      borderColor: "#ffffff",
    },
  ],
  // Medium Style 2 - Accent 6 (Green)
  [
    "{93296810-A885-4BE3-A3E7-6D5BEEA58F35}",
    {
      accent: "accent6",
      headerFill: "#16a34a",
      headerText: "#ffffff",
      bandFill: "#dcfce7",
      defaultFill: "#f0fdf4",
      borderColor: "#ffffff",
    },
  ],
]);

export const DEFAULT_TABLE_PALETTE: PptxTablePalette = {
  headerFill: "#dbeafe",
  headerText: "#0f172a",
  bandFill: "#f1f5f9",
  defaultFill: "#ffffff",
  borderColor: "#cbd5e1",
};

// Preset GUIDs also listed in LibreOffice's predefined-table-styles.cxx.
export const NO_STYLE: PptxTablePalette = {
  headerFill: "",
  headerText: "#000000",
  bandFill: "",
  defaultFill: "",
  borderColor: "",
  headerBold: false,
};
const fallbackTheme = parseThemeColors("");
type Preset = { family: TableStyleFamily; accent: number };
type StyleColors = { accent: string; dark: string; light: string; paired: string };

function builtinStyle(id: string | undefined): Preset | undefined {
  const token = id
    ?.trim()
    .toUpperCase()
    .replace(/^\{|\}$/g, "");
  return token ? builtinTableStyles.get(`{${token}}`) : undefined;
}

export function resolveTableStyleAccent(
  id: string | undefined,
  theme: PptxThemeColors | undefined,
) {
  const preset = builtinStyle(id);
  if (!preset?.accent) return undefined;
  const slot = `accent${preset.accent}`;
  if (preset.family === "medium2" && theme) return getDefinedThemeColor(theme, slot);
  return (theme ?? fallbackTheme).get(slot);
}

function colorsFor(
  preset: Preset,
  accentColor: string | undefined,
  theme?: PptxThemeColors,
): StyleColors {
  const dark = theme
    ? getDefinedThemeColor(theme, "dk1")
      ? theme.get("tx1")
      : undefined
    : undefined;
  const light = theme
    ? getDefinedThemeColor(theme, "lt1")
      ? theme.get("bg1")
      : undefined
    : undefined;
  const accent = preset.accent
    ? (accentColor ?? fallbackTheme.get(`accent${preset.accent}`))
    : dark;
  return {
    accent: accent ?? "#000000",
    dark: dark ?? "#000000",
    light: light ?? "#ffffff",
    paired:
      theme?.get(`accent${preset.accent + 1}`) ??
      fallbackTheme.get(`accent${preset.accent + 1}`) ??
      "#000000",
  };
}

function translucent(color: string, opacity: number): string {
  if (!/^#[\da-f]{6}$/i.test(color)) return color;
  const rgb = [1, 3, 5].map((i) => Number.parseInt(color.slice(i, i + 2), 16));
  return `rgba(${rgb.join(", ")}, ${opacity})`;
}

type StyleRule = (c: StyleColors, colored: boolean) => Partial<PptxTablePalette>;

// Rules separate a preset's palette from its outline and emphasized edges.
// An empty fill is transparent; the themed-2 backdrop is painted only once behind the cells.
const familyRules: Record<TableStyleFamily, StyleRule> = {
  themed1: ({ accent, light }, colored) =>
    colored
      ? {
          headerFill: accent,
          bandFill: translucent(accent, 0.4),
          headerText: light,
          borderColor: accent,
          borderMode: "grid",
          headerRule: light,
        }
      : { headerBold: false },
  themed2: ({ accent, dark, light }, colored) =>
    colored
      ? {
          tableFill: accent,
          bandFill: translucent(light, 0.2),
          headerText: light,
          bodyText: light,
          borderColor: blendColors(accent, light, 0.5),
          borderMode: "outline",
          headerRule: light,
          footerRule: light,
          columnRule: light,
        }
      : { headerBold: false, borderColor: dark, borderMode: "grid" },
  light1: ({ accent }) => ({
    borderColor: accent,
    borderMode: "horizontal-outline",
    headerRule: accent,
    footerRule: accent,
    bandFill: translucent(accent, 0.2),
  }),
  light2: ({ accent, light }) => ({
    headerFill: accent,
    headerText: light,
    borderColor: accent,
    borderMode: "outline",
    footerRule: accent,
  }),
  light3: ({ accent }) => ({
    bandFill: translucent(accent, 0.2),
    headerText: accent,
    borderColor: accent,
    borderMode: "grid",
    headerRule: accent,
    footerRule: accent,
  }),
  medium1: ({ accent, light }) => ({
    headerFill: accent,
    headerText: light,
    defaultFill: light,
    footerFill: light,
    bandFill: blendColors(accent, light, 0.2),
    borderColor: accent,
    borderMode: "row-grid",
    footerRule: accent,
  }),
  medium2: ({ accent, light }) => ({
    headerFill: accent,
    headerText: light,
    defaultFill: blendColors(accent, light, 0.2),
    bandFill: blendColors(accent, light, 0.4),
    borderColor: light,
    borderMode: "grid",
  }),
  medium3: ({ accent, dark, light }) => ({
    headerFill: accent,
    headerText: light,
    defaultFill: light,
    footerFill: light,
    bandFill: blendColors(dark, light, 0.2),
    borderColor: dark,
    borderMode: "horizontal-outline",
    headerRule: dark,
    footerRule: dark,
  }),
  medium4: ({ accent, dark, light }) => ({
    headerFill: blendColors(accent, light, 0.2),
    headerText: accent,
    defaultFill: blendColors(accent, light, 0.2),
    bandFill: blendColors(accent, light, 0.4),
    footerFill: blendColors(dark, light, 0.2),
    borderColor: accent,
    borderMode: "grid",
    footerRule: dark,
  }),
  dark1: ({ accent, dark, light }, colored) => {
    const base = colored ? dark : light;
    return {
      headerFill: dark,
      headerText: light,
      defaultFill: blendColors(accent, base, 0.2),
      bandFill: blendColors(accent, base, 0.4),
      footerFill: accent,
      columnFill: blendColors(accent, base, 0.6),
      borderMode: "none",
      headerRule: light,
      footerRule: light,
      columnRule: light,
    };
  },
  dark2: ({ accent, dark, light, paired }, colored) => ({
    headerFill: colored ? paired : dark,
    headerText: light,
    defaultFill: blendColors(accent, light, 0.2),
    bandFill: blendColors(accent, light, 0.4),
    footerFill: blendColors(accent, light, 0.2),
    borderMode: "none",
    footerRule: dark,
  }),
};

export function resolvePptxTablePalette(
  id: string | undefined,
  accentColor?: string,
  theme?: PptxThemeColors,
): PptxTablePalette {
  const preset = builtinStyle(id);
  if (!preset) return DEFAULT_TABLE_PALETTE;
  // Keep the established fallback colors for the four previously supported Medium 2 variants.
  const legacy = id && BUILTIN_TABLE_PALETTES.get(id.trim().toUpperCase());
  if (!accentColor && legacy) return legacy;
  const colors = colorsFor(preset, accentColor, theme);
  const base = { ...NO_STYLE, headerText: colors.dark, bodyText: colors.dark, headerBold: true };
  return { ...base, ...familyRules[preset.family](colors, preset.accent > 0) };
}
