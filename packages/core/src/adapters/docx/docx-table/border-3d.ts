import type { DocxBorderEdge } from "../docx-types.js";

export type BorderSide = "top" | "bottom" | "left" | "right";

export interface BevelStroke {
  color: string;
  width: number;
  /** Across the border line; negative is up or left. */
  offset: number;
}

/** Whether the outer half is lit, on the top and left sides. */
const LIT_OUTSIDE: Record<string, boolean> = {
  outset: true,
  inset: false,
  threedemboss: true,
  threedengrave: false,
};

/** A shade of a `#rrggbb` colour: toward white with a positive amount, toward black otherwise. */
function shade(color: string, amount: number): string {
  const hex = /^#([0-9a-f]{6})$/i.exec(color)?.[1];
  if (!hex) return color;
  const value = Number.parseInt(hex, 16);
  const channel = (shift: number) => {
    const from = (value >> shift) & 255;
    const to = amount > 0 ? 255 : 0;
    return Math.round(from + (to - from) * Math.abs(amount))
      .toString(16)
      .padStart(2, "0");
  };
  return `#${channel(16)}${channel(8)}${channel(0)}`;
}

/** The two strokes of a raised or sunk border on one side; `undefined` for other styles. */
export function bevelStrokes(
  style: string | undefined,
  color: string,
  sizePt: number,
  side: BorderSide,
): BevelStroke[] | undefined {
  const lit = LIT_OUTSIDE[(style ?? "").toLowerCase()];
  if (lit === undefined) return undefined;
  const width = Math.max(1, sizePt / 2);
  // A dark colour is lifted far enough for the two tones to stay apart.
  const [light, dark] = [shade(color, 0.6), shade(color, -0.35)];
  const near = side === "top" || side === "left";
  const outerLight = near === lit;
  const outer = { color: outerLight ? light : dark, width, offset: (near ? -1 : 1) * (width / 2) };
  const inner = { color: outerLight ? dark : light, width, offset: -outer.offset };
  return near ? [outer, inner] : [inner, outer];
}

/** Strokes a raised or sunk edge; `false` leaves any other style to the caller (#3724). */
export function strokeBevelEdge(
  ctx: CanvasRenderingContext2D,
  edge: DocxBorderEdge,
  [x1, y1, x2, y2]: readonly [number, number, number, number],
  side: BorderSide,
): boolean {
  const strokes = bevelStrokes(edge.style, edge.color, edge.sizePt, side);
  if (!strokes) return false;
  const [across, down] = y1 === y2 ? [0, 1] : [1, 0];
  ctx.save();
  ctx.setLineDash([]);
  for (const { color, width, offset } of strokes) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(x1 + across * offset, y1 + down * offset);
    ctx.lineTo(x2 + across * offset, y2 + down * offset);
    ctx.stroke();
  }
  ctx.restore();
  return true;
}
