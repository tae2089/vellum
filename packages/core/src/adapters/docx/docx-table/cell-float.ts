import type { DocxAnchor } from "../docx-anchor.js";
import type { PositionedCellMedia } from "../docx-table-emit.js";
import { mediaBox, type PlacedCellMedia } from "./cell-media.js";

export type FloatingCellMedia = PlacedCellMedia & { anchor: DocxAnchor };

/**
 * Where a drawing anchored to the page or its margin stands on any page (#3711); the
 * cell's own flow does not move it.
 */
export function pageAnchoredY({ vertical }: DocxAnchor, marginTop: number): number | undefined {
  if (!vertical || vertical.align) return;
  if (vertical.relative === "page" || vertical.relative === "topMargin") return vertical.offset;
  if (vertical.relative === "margin") return marginTop + vertical.offset;
}

/** A drawing with `wp:anchor`, which takes no room of its own in the cell's flow. */
export function isFloatingMedia(block: PlacedCellMedia): block is FloatingCellMedia {
  if (block.kind === "image") return Boolean(block.floating && block.anchor);
  return "anchor" in block && Boolean(block.anchor);
}

/** Text beside a drawing narrower than this goes under it instead. */
const MIN_SIDE_PT = 36;

/** `wp:positionV` measured from the paragraph or line; other anchors stay level with it. */
function drop({ vertical }: DocxAnchor): number {
  const own = vertical?.relative === "paragraph" || vertical?.relative === "line";
  return own && !vertical?.align ? (vertical?.offset ?? 0) : 0;
}

export interface CellFloats {
  /** Where the text may run, for a paragraph starting at `y`. */
  area: (y: number) => { x: number; width: number };
  /** Places a picture anchored at `y` and returns it with the next free text top. */
  add: (
    block: FloatingCellMedia,
    y: number,
  ) => { x: number; y: number; width: number; height: number; textTop: number };
  bottom: () => number;
  /** Where text narrowed at `y` gets the whole cell back, if it is narrowed there. */
  clearOf: (y: number) => number | undefined;
}

/** The floating pictures of one cell whose text area starts at `left` (#2935). */
export function cellFloats(left: number, width: number): CellFloats {
  const taken: Array<{ x: number; right: number; bottom: number }> = [];
  let bottom = 0;
  return {
    bottom: () => bottom,
    clearOf(y) {
      const ends = taken.filter((item) => y < item.bottom).map((item) => item.bottom);
      return ends.length ? Math.max(...ends) : undefined;
    },
    area(y) {
      let from = left;
      let to = left + width;
      for (const item of taken) {
        if (y >= item.bottom) continue;
        // Text takes the wider side of the picture.
        if (item.x - from >= to - item.right) to = Math.min(to, item.x);
        else from = Math.max(from, item.right);
      }
      return { x: from, width: Math.max(12, to - from) };
    },
    add(block, y) {
      const { anchor } = block;
      const scale = block.widthPt > width ? width / block.widthPt : 1;
      const [w, h] = [block.widthPt * scale, block.heightPt * scale];
      const room = width - w;
      const share = anchor.align === "center" ? 0.5 : anchor.align === "right" ? 1 : 0;
      const dx = anchor.align === "offset" ? anchor.offset : room * share;
      const x = left + Math.max(0, Math.min(room, dx));
      // One placed by the page takes no room here and nothing wraps around it.
      if (pageAnchoredY(anchor, 0) !== undefined) return { x, y, width: w, height: 0, textTop: y };
      const top = Math.max(0, y + drop(anchor));
      const end = top + h + anchor.bottom;
      bottom = Math.max(bottom, top + h);
      const beside = Math.max(x - anchor.left - left, left + width - (x + w + anchor.right));
      const under =
        anchor.wrap === "topBottom" || (anchor.wrap === "square" && beside < MIN_SIDE_PT);
      if (anchor.wrap === "square" && !under)
        taken.push({ x: x - anchor.left, right: x + w + anchor.right, bottom: end });
      return { x, y: top, width: w, height: h, textTop: under ? end : y };
    },
  };
}

/**
 * Places the media that comes before paragraph `index` (#2598) and returns where
 * that paragraph starts. Floating pictures take no room of their own.
 */
export function placeCellMedia(
  floats: CellFloats,
  blocks: readonly PlacedCellMedia[],
  at: { index: number; last: number; left: number; width: number },
  y: number,
  media: PositionedCellMedia[],
): number {
  let top = y;
  for (const block of blocks) {
    const floating = isFloatingMedia(block);
    if ((block.before ?? (floating ? 0 : at.last)) !== at.index) continue;
    if (floating) {
      const placed = floats.add(block, top);
      const { width } = placed;
      // Its own height, also where it takes none of the cell's.
      const height = placed.height || (block.heightPt * width) / block.widthPt;
      media.push({ block, relX: placed.x, relY: placed.y, width, height });
      top = placed.textTop;
      continue;
    }
    const { dx, width, height } = mediaBox(block, at.width);
    media.push({ block, relX: at.left + dx, relY: top, width, height });
    top += height + 4;
  }
  return top;
}
