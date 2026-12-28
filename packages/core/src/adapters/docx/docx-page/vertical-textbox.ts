import type { LayoutCell, LayoutLine, LayoutShape } from "../docx-layout-types.js";
import type { DocxTableBorders } from "../docx-types.js";
import type { TextboxContent } from "./textbox.js";
import { VERTICAL_CELL_PAD as PAD } from "./vertical-cell.js";

/** The upright layout of a box: what `textboxContent` of an upright box gives. */
type Upright = (
  shape: LayoutShape,
  textbox: TextboxContent,
) => { lines: LayoutLine[]; cells: LayoutCell[] };

type Area = { x: number; y: number; width: number; height: number };
type Turn = "tbRl" | "btLr";

/** Where an area of the upright layout lands once it is turned a quarter into the shape. */
function turnArea(shape: LayoutShape, turn: Turn, area: Area): Area {
  const size = { width: area.height, height: area.width };
  return turn === "tbRl"
    ? { x: shape.x + shape.width - area.y - area.height, y: shape.y + area.x, ...size }
    : { x: shape.x + area.y, y: shape.y + shape.height - area.x - area.width, ...size };
}

function turnBorders(borders: DocxTableBorders, turn: Turn): DocxTableBorders {
  const { top, right, bottom, left } = borders;
  return turn === "tbRl"
    ? { right: top, bottom: right, left: bottom, top: left }
    : { left: top, bottom: left, right: bottom, top: right };
}

/** A line becomes a borderless vertical cell of its own, its alignment baked into its runs. */
function lineCell(
  shape: LayoutShape,
  textbox: TextboxContent,
  turn: Turn,
  line: LayoutLine,
  left: number,
): LayoutCell {
  const runs = line.runs.map((run) => ({ ...run, x: run.x + line.x - left }));
  const area = {
    x: left - PAD,
    y: line.y - PAD,
    width: line.width + line.x - left + 2 * PAD,
    height: line.height + 2 * PAD,
  };
  return {
    ...turnArea(shape, turn, area),
    borders: {},
    textDirection: turn,
    ...(textbox.vertical?.sideways ? { sideways: true } : {}),
    lines: [{ ...line, x: 0, runs }],
  };
}

/**
 * The content of a `vert` box: laid out upright in a box with its sides exchanged, then turned
 * a quarter with its tables (#3414, #3543).
 */
export function verticalContent(
  shape: LayoutShape,
  textbox: TextboxContent,
  upright: Upright,
): LayoutCell[] {
  const turn = textbox.vertical?.direction ?? "tbRl";
  const { left, top, right, bottom } = textbox.insets;
  const insets =
    turn === "tbRl"
      ? { left: top, top: right, right: bottom, bottom: left }
      : { left: bottom, top: left, right: top, bottom: right };
  const virtual = { ...shape, x: 0, y: 0, width: shape.height, height: shape.width };
  const content = upright(virtual, { ...textbox, insets, autoFit: false });
  const boxed = content.cells.map((cell) => ({
    ...cell,
    ...turnArea(shape, turn, cell),
    ...(cell.borders ? { borders: turnBorders(cell.borders, turn) } : {}),
    lines: [],
  }));
  return [
    ...boxed,
    ...content.lines.map((line) => lineCell(shape, textbox, turn, line, insets.left)),
    ...content.cells.flatMap((cell) =>
      cell.lines.map((line) => lineCell(shape, textbox, turn, line, line.x)),
    ),
  ];
}
