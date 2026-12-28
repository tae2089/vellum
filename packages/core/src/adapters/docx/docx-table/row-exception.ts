import { parseCellMargins } from "../docx-cell-spacing.js";
import { directProperty } from "../docx-horizontal-merge.js";
import { parseShadingFill } from "../docx-style-props.js";
import {
  isVisibleBorderSide,
  parseRawTableBorders,
  type RawTableBorders,
} from "../docx-table-borders.js";
import type { DocxCellMargins } from "../docx-types.js";
import { matchTagBlocks } from "../docx-xml.js";

export interface RowProperties {
  rawTblBorders: RawTableBorders | undefined;
  hasTblBordersTag: boolean;
  margins?: DocxCellMargins;
  shading?: string;
  /** Horizontal edges this row takes wherever it sits in the table. */
  rowEdges?: RawTableBorders;
}

function exceptionXml(row: { body: string } | undefined): string {
  return row ? directProperty(row.body, "w:tblPrEx", "w:tc") : "";
}

function exceptionBorders(xml: string): RawTableBorders | undefined {
  return parseRawTableBorders(matchTagBlocks(xml, "w:tblBorders")[0]?.body);
}

/** A neighbour's visible exception edge wins the shared line, so it is not painted over. */
function shared(side: RawTableBorders["top"]) {
  return isVisibleBorderSide(side) ? side : undefined;
}

/** Table properties of row `r` with its `w:tblPrEx` applied over the table's own (#2762). */
export function rowProperties<T extends RowProperties>(
  rows: ReadonlyArray<{ body: string }>,
  r: number,
  table: T,
): T {
  const [above, own, below] = [r - 1, r, r + 1].map((i) => exceptionXml(rows[i]));
  if (!above && !own && !below) return table;
  const borders = exceptionBorders(own ?? "");
  const top = borders?.top ?? shared(exceptionBorders(above ?? "")?.bottom);
  const bottom = borders?.bottom ?? shared(exceptionBorders(below ?? "")?.top);
  const shading = parseShadingFill(own ?? "");
  const margins = parseCellMargins(own ?? "", "w:tblCellMar", table.margins);
  return {
    ...table,
    ...(margins ? { margins } : {}),
    ...(shading ? { shading } : {}),
    ...(borders
      ? { rawTblBorders: { ...table.rawTblBorders, ...borders }, hasTblBordersTag: true }
      : {}),
    ...(top || bottom
      ? { rowEdges: { ...(top ? { top } : {}), ...(bottom ? { bottom } : {}) } }
      : {}),
  };
}
