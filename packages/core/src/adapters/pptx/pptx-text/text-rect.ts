import type { PptxTextBox } from "../pptx-types.js";
import { verticalTurn } from "../pptx-word-art.js";

/** Insets of a preset's text rectangle from its bounding box, in points. */
type Inset = { left?: number; top?: number; right?: number; bottom?: number };
type PresetInset = (width: number, height: number, adj: PptxTextBox["adjustments"]) => Inset;

const share =
  (left: number, top: number, right = left, bottom = top): PresetInset =>
  (w, h) => ({ left: w * left, top: h * top, right: w * right, bottom: h * bottom });

/** Slanted sides: keep clear of where the edge runs a quarter of the way down. */
const slant = (w: number, h: number, part: number) => Math.min(w * part, h * 0.5);

const arrowHead = (length: number, thickness: number, adj2: number | undefined) =>
  adj2 === undefined
    ? Math.min(length * 0.4, thickness * 0.65)
    : Math.min(length, Math.min(length, thickness) * adj2);
const shaft = (adj1: number | undefined) => (1 - Math.min(1, adj1 ?? 0.5)) / 2;

const ellipse = share((1 - Math.SQRT1_2) / 2, (1 - Math.SQRT1_2) / 2);
const diamond = share(0.25, 0.25);

/** Follows the outlines that `drawPresetShapePath` paints, so text stays inside them. */
const PRESETS = new Map<string, PresetInset>([
  ["ellipse", ellipse],
  ["flowChartConnector", ellipse],
  ["diamond", diamond],
  ["flowChartDecision", diamond],
  ["triangle", share(0.25, 0.5, 0.25, 0)],
  ["rtTriangle", share(1 / 12, 7 / 12, 5 / 12, 1 / 12)],
  ["star5", share(0.31, 0.36, 0.31, 0.26)],
  [
    "roundRect",
    (w, h, adj) => {
      const inset = Math.min(w, h) * Math.min(0.5, adj?.adj ?? 0.16667) * 0.29289;
      return { left: inset, top: inset, right: inset, bottom: inset };
    },
  ],
  [
    "hexagon",
    (w, h) => {
      const side = slant(w, h, 0.25) / 2;
      return { left: side, right: side, top: h / 4, bottom: h / 4 };
    },
  ],
  [
    "parallelogram",
    (w, h) => {
      const side = slant(w, h, 0.25) * 0.75;
      return { left: side, right: side, top: h / 4, bottom: h / 4 };
    },
  ],
  [
    "trapezoid",
    (w, h) => {
      const side = slant(w, h, 0.2) * 0.75;
      return { left: side, right: side, top: h / 4 };
    },
  ],
  ["homePlate", (w, h) => ({ right: slant(w, h, 0.3) / 2 })],
  ["chevron", (w, h) => ({ left: slant(w, h, 0.3), right: slant(w, h, 0.3) })],
  ["wedgeRectCallout", share(0, 0, 0, 0.22)],
  ["wedgeRoundRectCallout", share(0, 0, 0, 0.22)],
  [
    "rightArrow",
    (w, h, adj) => {
      const side = h * shaft(adj?.adj1);
      return { top: side, bottom: side, right: arrowHead(w, h, adj?.adj2) / 2 };
    },
  ],
  [
    "leftArrow",
    (w, h, adj) => {
      const side = h * shaft(adj?.adj1);
      return { top: side, bottom: side, left: arrowHead(w, h, adj?.adj2) / 2 };
    },
  ],
  [
    "upArrow",
    (w, h, adj) => {
      const side = w * shaft(adj?.adj1);
      return { left: side, right: side, top: arrowHead(h, w, adj?.adj2) / 2 };
    },
  ],
  [
    "downArrow",
    (w, h, adj) => {
      const side = w * shaft(adj?.adj1);
      return { left: side, right: side, bottom: arrowHead(h, w, adj?.adj2) / 2 };
    },
  ],
]);

/**
 * Vertical text is laid out sideways and then turned about the shape center, so the rectangle is
 * turned back about that center first (#3462). An off-center rectangle moves as it turns.
 */
function beforeTurn(shape: PptxTextBox, rect: PptxTextBox): PptxTextBox {
  const turn = verticalTurn(shape.vert);
  if (turn === 0) return rect;
  const cx = shape.x + shape.width / 2;
  const cy = shape.y + shape.height / 2;
  const dx = rect.x + rect.width / 2 - cx;
  const dy = rect.y + rect.height / 2 - cy;
  const [tx, ty] = turn > 0 ? [dy, -dx] : [-dy, dx];
  return { ...rect, x: cx + tx - rect.width / 2, y: cy + ty - rect.height / 2 };
}

/** The part of a shape that its text is laid out in (#2740). */
export function presetTextBox(box: PptxTextBox): PptxTextBox {
  const preset = box.shapeType ? PRESETS.get(box.shapeType) : undefined;
  if (!preset) return box;
  const inset = preset(box.width, box.height, box.adjustments);
  const { top = 0, bottom = 0 } = inset;
  let { left = 0, right = 0 } = inset;
  // Text is never mirrored; a top-to-bottom flip turns it, which mirrors its side of the shape.
  if (Boolean(box.flipH) !== Boolean(box.flipV)) [left, right] = [right, left];
  return beforeTurn(box, {
    ...box,
    x: box.x + left,
    y: box.y + top,
    width: Math.max(1, box.width - left - right),
    height: Math.max(1, box.height - top - bottom),
  });
}
