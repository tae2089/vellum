import { VellumError } from "../../errors.js";
import { DOCX_MAX_GRID_SPAN } from "../office-limits.js";
import { matchBalancedTags } from "../office-xml-balance.js";
import { getXmlAttr, matchTagBlocks } from "./docx-xml.js";

// Descendant tables must never supply missing properties for their parent.
export function directProperty(xml: string, tag: string, stop: string) {
  const first = matchBalancedTags(xml, [tag, stop])[0];
  return first?.tag === tag ? first.body : "";
}

function checkedSpan(value: number) {
  if (value > DOCX_MAX_GRID_SPAN)
    throw new VellumError("DOCUMENT_OPEN_FAILED", `DOCX gridSpan exceeds ${DOCX_MAX_GRID_SPAN}.`);
  return value;
}

// Resolve the legacy merge before parsing content or calculating outer borders.
export function horizontalCells(row: string) {
  const result: Array<{ body: string; colSpan: number }> = [];
  let merging = false;
  for (const tc of matchTagBlocks(row, "w:tc")) {
    const props = directProperty(tc.body, "w:tcPr", "w:tbl");
    // A cell deleted under change tracking is not part of the shown table (#2828).
    if (matchTagBlocks(props, "w:cellDel").length > 0) continue;
    const grid = matchTagBlocks(props, "w:gridSpan")[0];
    const raw = grid ? getXmlAttr(grid.header, "w:val") : null;
    const span = checkedSpan(Math.max(1, Number.parseInt(raw ?? "1", 10) || 1));
    const merge = matchTagBlocks(props, "w:hMerge")[0];
    const mode = merge ? (getXmlAttr(merge.header, "w:val") ?? "continue") : undefined;
    const owner = result.at(-1);
    if (mode === "continue" && merging && owner) {
      owner.colSpan = checkedSpan(owner.colSpan + span);
      continue;
    }
    merging = mode === "restart";
    result.push({ body: tc.body, colSpan: span });
  }
  return result;
}
