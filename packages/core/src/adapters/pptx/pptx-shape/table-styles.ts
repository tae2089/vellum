import { blendColors } from "../pptx-color-utils.js";
import { getDefinedThemeColor, type PptxThemeColors } from "../pptx-theme.js";

export interface PptxTablePalette {
  headerFill: string;
  headerText: string;
  bandFill: string;
  defaultFill: string;
  borderColor: string;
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

function builtinStyle(id: string | undefined) {
  return id ? BUILTIN_TABLE_PALETTES.get(id.trim().toUpperCase()) : undefined;
}

export function resolveTableStyleAccent(
  id: string | undefined,
  theme: PptxThemeColors | undefined,
) {
  const accent = builtinStyle(id)?.accent;
  return theme && accent ? getDefinedThemeColor(theme, accent) : undefined;
}

export function resolvePptxTablePalette(
  id: string | undefined,
  accentColor?: string,
): PptxTablePalette {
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
