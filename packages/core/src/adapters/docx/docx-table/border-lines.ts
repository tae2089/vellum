import type { DocxBorderStyle, DocxTableBorderSide } from "../docx-types.js";

export interface BorderStroke {
  points: Array<[number, number]>;
  width: number;
  /** A shade of its own; without one the border's colour. */
  color?: string;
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

/** `color` mixed with white. */
function lighter(color: string): string {
  const channels = [1, 3, 5].map((i) => Number.parseInt(color.slice(i, i + 2), 16) || 0);
  return `#${channels
    .map((c) =>
      Math.round(c + (255 - c) * 0.625)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

const RELIEF = new Set<DocxBorderStyle>(["emboss", "engrave", "outset", "inset"]);

/**
 * The raised and sunken looks (#3449): the top and left edges take one shade, the others
 * the opposite; emboss and engrave are a ridge of both, outermost first.
 */
function relief(
  side: DocxTableBorderSide,
  from: [number, number],
  to: [number, number],
  normal: [number, number],
  lit: boolean,
): BorderStroke[] {
  const raised = side.style === "outset" || side.style === "emboss";
  const shades = [lighter(side.color), side.color];
  if (raised !== lit) shades.reverse();
  if (side.style === "outset" || side.style === "inset")
    return [{ points: [from, to], width: side.sizePt, color: shades[0] }];
  const width = Math.max(0.75, side.sizePt / 2);
  return [-0.5, 0.5].map((at, i) => {
    const move = ([x, y]: [number, number]): [number, number] => [
      x + normal[0] * at * width,
      y + normal[1] * at * width,
    ];
    return { points: [move(from), move(to)], width, color: shades[i] };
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
  /** The y axis points up, as in PDF. */
  up = false,
): BorderStroke[] {
  const length = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1;
  const normal: [number, number] = [-(to[1] - from[1]) / length, (to[0] - from[0]) / length];
  // Two hairlines closer than this blur into one thick line at 100% (#3437).
  const least = side.style === "double" || side.style === "doubleWave" ? 2.5 : 1.5;
  const gap = Math.max(least, side.sizePt * 0.9);
  if (RELIEF.has(side.style)) {
    // The top and left edges are those whose inside lies down or to the right.
    const inside: [number, number] = [normal[0] * inward, normal[1] * inward];
    const lit = inside[0] + (up ? -inside[1] : inside[1]) > 0;
    return relief(side, from, to, inside, lit);
  }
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
