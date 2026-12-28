import type { DocxBorderStyle, DocxTableBorderSide } from "../docx-types.js";

export interface BorderStroke {
  points: Array<[number, number]>;
  width: number;
}

/** Parallel lines of a style, outermost first: offset in gaps and width as a share of `sz`. */
const PARALLEL: Partial<Record<DocxBorderStyle, ReadonlyArray<[number, number]>>> = {
  double: [
    [-0.5, 0.45],
    [0.5, 0.45],
  ],
  doubleWave: [
    [-0.6, 0.3],
    [0.6, 0.3],
  ],
  triple: [
    [-1, 0.3],
    [0, 0.3],
    [1, 0.3],
  ],
  thinThick: [
    [-0.8, 0.3],
    [0.4, 0.9],
  ],
  thickThin: [
    [-0.4, 0.9],
    [0.8, 0.3],
  ],
  thinThickThin: [
    [-1.2, 0.25],
    [0, 0.7],
    [1.2, 0.25],
  ],
};

export function borderDash(side: DocxTableBorderSide): number[] {
  const dash = Math.max(3, side.sizePt * 3);
  const gap = Math.max(2, side.sizePt * 2);
  const dot = Math.max(1, side.sizePt);
  if (side.style === "dashed") return [dash, gap];
  if (side.style === "dotted") return [dot, Math.max(2, side.sizePt * 1.5)];
  if (side.style === "dashDot") return [dash, gap, dot, gap];
  if (side.style === "dashDotDot") return [dash, gap, dot, gap, dot, gap];
  return [];
}

function wave(
  [ax, ay]: [number, number],
  [bx, by]: [number, number],
  [nx, ny]: [number, number],
  height: number,
): Array<[number, number]> {
  const steps = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay) / 2));
  return Array.from({ length: steps + 1 }, (_, i) => {
    const offset = [0, 1, 0, -1][i % 4] ?? 0;
    return [
      ax + ((bx - ax) * i) / steps + nx * offset * height,
      ay + ((by - ay) * i) / steps + ny * offset * height,
    ];
  });
}

/**
 * The lines that make up one border from `from` to `to` (#2807). `inward` is +1
 * when the normal (-dy, dx) of that direction points into the cell.
 */
export function borderStrokes(
  side: DocxTableBorderSide,
  from: [number, number],
  to: [number, number],
  inward: 1 | -1,
): BorderStroke[] {
  const length = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1;
  const normal: [number, number] = [-(to[1] - from[1]) / length, (to[0] - from[0]) / length];
  // Two hairlines closer than this blur into one thick line at 100% (#3437).
  const least = side.style === "double" || side.style === "doubleWave" ? 2.5 : 1.5;
  const gap = Math.max(least, side.sizePt * 0.9);
  const lines = PARALLEL[side.style] ?? [[0, 1] as [number, number]];
  const wavy = side.style === "wave" || side.style === "doubleWave";
  return lines.map(([at, share]) => {
    const shift = at * gap * inward;
    const a: [number, number] = [from[0] + normal[0] * shift, from[1] + normal[1] * shift];
    const b: [number, number] = [to[0] + normal[0] * shift, to[1] + normal[1] * shift];
    return {
      width: share === 1 ? side.sizePt : Math.max(0.5, side.sizePt * share),
      points: wavy ? wave(a, b, normal, Math.max(1, side.sizePt * 0.4)) : [a, b],
    };
  });
}
