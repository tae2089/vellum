import { blendColors } from "../pptx-color-utils.js";
import { getDefinedThemeColor, type PptxThemeColors, parseThemeColors } from "../pptx-theme.js";

export interface PptxTablePalette {
  headerFill: string;
  headerText: string;
  bandFill: string;
  defaultFill: string;
  borderColor: string;
  horizontalBordersOnly?: boolean;
  headerBold?: boolean;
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
const SPECIAL_PALETTES = new Map<string, PptxTablePalette>([
  ["{2D5ABB26-0587-4C30-8999-92F81FD0307C}", NO_STYLE],
  ["{5940675A-B579-460E-94D1-54222C63F5DA}", { ...NO_STYLE, borderColor: "#000000" }],
  [
    "{9D7B26C5-4107-4FEC-AEDC-1716B250A1EF}",
    {
      ...NO_STYLE,
      headerBold: true,
      bandFill: "rgba(0, 0, 0, 0.2)",
      borderColor: "#000000",
      horizontalBordersOnly: true,
    },
  ],
  [
    "{E8034E78-7F5D-4C2E-B375-FC64B27BC917}",
    {
      ...DEFAULT_TABLE_PALETTE,
      headerFill: "#000000",
      headerText: "#ffffff",
      bandFill: "#cccccc",
      defaultFill: "#e7e7e7",
      borderColor: "#ffffff",
      horizontalBordersOnly: true,
    },
  ],
]);

const THEMED_STYLE_1_IDS = [
  "{3C2FFA5D-87B4-456A-9821-1D502468CF0F}",
  "{284E427A-3D55-4303-BF80-6455036E1DE7}",
  "{69C7853C-536D-4A76-A0AE-DD22124D55A5}",
  "{775DCB02-9BB8-47FD-8907-85C794F793BA}",
  "{35758FB7-9AC5-4552-8A53-C91805E547FA}",
  "{08FB837D-C827-4EFA-A057-4D05807E0F7C}",
];
const fallbackTheme = parseThemeColors("");

function themedStyleAccent(id: string | undefined): string | undefined {
  const index = id ? THEMED_STYLE_1_IDS.indexOf(id.trim().toUpperCase()) : -1;
  return index < 0 ? undefined : `accent${index + 1}`;
}

function builtinStyle(id: string | undefined) {
  return id ? BUILTIN_TABLE_PALETTES.get(id.trim().toUpperCase()) : undefined;
}

export function resolveTableStyleAccent(
  id: string | undefined,
  theme: PptxThemeColors | undefined,
) {
  const themed = themedStyleAccent(id);
  if (themed) return (theme ?? fallbackTheme).get(themed);
  const accent = builtinStyle(id)?.accent;
  return theme && accent ? getDefinedThemeColor(theme, accent) : undefined;
}

export function resolvePptxTablePalette(
  id: string | undefined,
  accentColor?: string,
): PptxTablePalette {
  const special = id ? SPECIAL_PALETTES.get(id.trim().toUpperCase()) : undefined;
  if (special) return special;
  const themed = themedStyleAccent(id);
  if (themed) {
    const accent = accentColor ?? fallbackTheme.get(themed) ?? "#2563eb";
    return {
      ...DEFAULT_TABLE_PALETTE,
      headerFill: accent,
      headerText: "#ffffff",
      defaultFill: "",
      bandFill: "",
      borderColor: accent,
    };
  }
  const style = builtinStyle(id);
  if (!style) return DEFAULT_TABLE_PALETTE;
  const { accent: _accent, ...palette } = style;
  if (!accentColor) return palette;
  return {
    ...palette,
    headerFill: accentColor,
    defaultFill: blendColors(accentColor, "#ffffff", 0.2),
    bandFill: blendColors(accentColor, "#ffffff", 0.4),
  };
}
