export interface DxfLayerInfo {
  name: string;
  colorIndex: number;
  colorHex: string;
  off: boolean;
  frozen: boolean;
  visible: boolean;
}

const ACI_PALETTE: Record<number, string> = {
  1: "#dc2626", // Red
  2: "#ca8a04", // Yellow (darkened for light background legibility)
  3: "#16a34a", // Green
  4: "#0891b2", // Cyan
  5: "#2563eb", // Blue
  6: "#c026d3", // Magenta
  7: "#0f172a", // White/Black
  8: "#475569", // Dark gray
  9: "#94a3b8", // Light gray
  10: "#ef4444",
  30: "#ea580c",
  40: "#d97706",
  50: "#eab308",
  60: "#84cc16",
  70: "#22c55e",
  90: "#10b981",
  130: "#06b6d4",
  140: "#0284c7",
  150: "#3b82f6",
  170: "#6366f1",
  190: "#8b5cf6",
  210: "#d946ef",
  230: "#ec4899",
  250: "#1e293b",
  251: "#334155",
  252: "#64748b",
  253: "#94a3b8",
  254: "#cbd5e1",
  255: "#e2e8f0",
};

/** Maps an AutoCAD Color Index (ACI) to a readable CSS hex color on light CAD backgrounds. */
export function aciToHex(aci: number, fallback = "#1d4ed8"): string {
  const idx = Math.abs(Math.trunc(aci));
  if (idx === 0 || idx === 256) return fallback;
  return ACI_PALETTE[idx] ?? fallback;
}

export function buildLayerInfo(name: string, rawColor: number, flags: number): DxfLayerInfo {
  const off = rawColor < 0;
  const frozen = (flags & 1) === 1;
  const colorIndex = rawColor === 0 ? 7 : Math.abs(rawColor);
  return {
    name,
    colorIndex,
    colorHex: aciToHex(colorIndex),
    off,
    frozen,
    visible: !off && !frozen,
  };
}
