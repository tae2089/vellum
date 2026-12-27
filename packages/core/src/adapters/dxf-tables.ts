export interface DxfLayerInfo {
  name: string;
  colorIndex: number;
  trueColor?: number;
  colorHex: string;
  off: boolean;
  frozen: boolean;
  visible: boolean;
}

const ACI_BASE_PALETTE: Readonly<Record<number, string>> = {
  1: "#dc2626", // Red (slightly darkened for light CAD background legibility)
  2: "#ca8a04", // Yellow (darkened for light background legibility)
  3: "#16a34a", // Green
  4: "#0891b2", // Cyan
  5: "#2563eb", // Blue
  6: "#c026d3", // Magenta
  7: "#0f172a", // White/Black
  8: "#475569", // Dark gray
  9: "#94a3b8", // Light gray
  250: "#1e293b",
  251: "#334155",
  252: "#64748b",
  253: "#94a3b8",
  254: "#cbd5e1",
  255: "#e2e8f0",
};

const ACI_VALUE_STEPS = [1, 1, 0.8, 0.8, 0.6, 0.6, 0.5, 0.5, 0.3, 0.3] as const;

function hsvToHex(hueDeg: number, sat: number, val: number): string {
  const c = val * sat;
  const x = c * (1 - Math.abs(((hueDeg / 60) % 2) - 1));
  const m = val - c;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hueDeg < 60) [r, g, b] = [c, x, 0];
  else if (hueDeg < 120) [r, g, b] = [x, c, 0];
  else if (hueDeg < 180) [r, g, b] = [0, c, x];
  else if (hueDeg < 240) [r, g, b] = [0, x, c];
  else if (hueDeg < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const toHex = (ch: number) =>
    Math.round((ch + m) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

/** Maps AutoCAD Color Index (ACI 1..255) to a CSS hex color (#1494). */
export function aciToHex(aci: number, fallback = "#1d4ed8"): string {
  const idx = Math.abs(Math.trunc(aci));
  if (idx === 0 || idx === 256 || idx > 255) return fallback;
  const base = ACI_BASE_PALETTE[idx];
  if (base) return base;
  const offset = idx - 10;
  const hueDeg = Math.floor(offset / 10) * 15;
  const row = offset % 10;
  const val = ACI_VALUE_STEPS[row] ?? 1;
  const sat = row % 2 === 0 ? 1 : 0.5;
  return hsvToHex(hueDeg, sat, val);
}

/** Converts a DXF group code 420 24-bit RGB integer (`0x00RRGGBB`) to a CSS hex color (#1647). */
export function trueColorToHex(rgb: number): string {
  const clamped = Math.trunc(rgb) & 0x00ff_ffff;
  return `#${clamped.toString(16).padStart(6, "0")}`;
}

/** Parses a DXF group code 420 truecolor integer string, rejecting out-of-range/non-finite values. */
export function parseTrueColor(raw: string): number | undefined {
  const intVal = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(intVal) || intVal < 0 || intVal > 0x00ff_ffff) return undefined;
  return intVal;
}

/** Looks up a DXF layer definition case-insensitively (#1665). */
export function findLayerInfo(
  layers: Readonly<Record<string, DxfLayerInfo>>,
  name: string | undefined,
): DxfLayerInfo | undefined {
  const target = name ?? "0";
  if (Object.hasOwn(layers, target)) return layers[target];
  const upper = target.toUpperCase();
  for (const [key, info] of Object.entries(layers)) {
    if (key.toUpperCase() === upper) return info;
  }
  return undefined;
}

export function buildLayerInfo(
  name: string,
  rawColor: number,
  flags: number,
  trueColor?: number,
): DxfLayerInfo {
  const off = rawColor < 0;
  const frozen = (flags & 1) === 1;
  const colorIndex = rawColor === 0 ? 7 : Math.abs(rawColor);
  const validTrueColor =
    trueColor !== undefined && Number.isFinite(trueColor) && trueColor >= 0 && trueColor <= 0xffffff
      ? Math.trunc(trueColor)
      : undefined;
  return {
    name,
    colorIndex,
    ...(validTrueColor !== undefined ? { trueColor: validTrueColor } : {}),
    colorHex: validTrueColor !== undefined ? trueColorToHex(validTrueColor) : aciToHex(colorIndex),
    off,
    frozen,
    visible: !off && !frozen,
  };
}

export function buildDxfWarnings(
  unsupported: Readonly<Record<string, number>>,
  extWarnings: number,
  paperSpaceCount: number,
): string[] {
  const warnings = Object.entries(unsupported).map(
    ([type, count]) => `Unsupported DXF entity omitted: ${type} (${count}).`,
  );
  if (extWarnings > 0) {
    warnings.push(
      `Non-default 3D DXF extrusion direction ignored on ${extWarnings} entit${extWarnings === 1 ? "y" : "ies"}.`,
    );
  }
  if (paperSpaceCount > 0) {
    warnings.push(`Paper-space DXF entities omitted from model view (${paperSpaceCount}).`);
  }
  return warnings;
}
