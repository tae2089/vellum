import type { XlsxTextBox, XlsxTextLayout } from "../xlsx-text-pieces.js";

type Point = { x: number; y: number };
type Spin = NonNullable<XlsxTextLayout["spin"]>;
type Distance = (point: Point) => number;

function corners({ x, y, w, h }: XlsxTextBox): Point[] {
  return [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ];
}

function clipPolygon(input: Point[], distance: Distance): Point[] {
  const output: Point[] = [];
  let previous = input.at(-1);
  if (!previous) return output;
  let before = distance(previous);
  for (const next of input) {
    const after = distance(next);
    if (before >= 0 !== after >= 0) {
      const ratio = before / (before - after);
      output.push({
        x: previous.x + (next.x - previous.x) * ratio,
        y: previous.y + (next.y - previous.y) * ratio,
      });
    }
    if (after >= 0) output.push(next);
    previous = next;
    before = after;
  }
  return output;
}

function bounds(points: Point[]): XlsxTextBox {
  const xs = points.map(({ x }) => x);
  const ys = points.map(({ y }) => y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/** Intersect the rotated strip with the same rectangle that clips its canvas glyphs. */
export function clipTurnedTextBox(box: XlsxTextBox, spin: Spin, clip: XlsxTextBox) {
  if (box.w <= 0 || box.h <= 0) return undefined;
  const cos = Math.cos(spin.angle);
  const sin = Math.sin(spin.angle);
  const pagePoints = corners(box).map(({ x, y }) => ({
    x: spin.x + x * cos - y * sin,
    y: spin.y + x * sin + y * cos,
  }));
  const edges: Distance[] = [
    ({ x }) => x - clip.x,
    ({ x }) => clip.x + clip.w - x,
    ({ y }) => y - clip.y,
    ({ y }) => clip.y + clip.h - y,
  ];
  if (edges.every((edge) => pagePoints.every((p) => edge(p) >= 0))) {
    return { pageBox: bounds(pagePoints), localBox: box };
  }
  const clipped = edges.reduce(clipPolygon, pagePoints);
  if (clipped.length < 3) return undefined;
  const pageBox = bounds(clipped);
  if (pageBox.w <= 1e-8 || pageBox.h <= 1e-8) return undefined;
  const polygon = clipped.map(({ x, y }) => ({
    x: (x - spin.x) * cos + (y - spin.y) * sin,
    y: (y - spin.y) * cos - (x - spin.x) * sin,
  }));
  return { pageBox, localBox: bounds(polygon), polygon };
}

export function selectionClipPath(polygon: Point[], box: XlsxTextBox): string {
  const percent = (v: number) => `${Math.max(0, Math.min(100, v * 100)).toFixed(4)}%`;
  const points = polygon.map(
    ({ x, y }) => `${percent((x - box.x) / box.w)} ${percent((y - box.y) / box.h)}`,
  );
  return `polygon(${points.join(", ")})`;
}
