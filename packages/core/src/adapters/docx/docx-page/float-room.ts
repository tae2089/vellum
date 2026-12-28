import type { DocxAnchor } from "../docx-anchor.js";
import type { LayoutState } from "../docx-layout.js";
import type { DocxBlock } from "../docx-types.js";

type Floating = { anchor: DocxAnchor; widthPt: number; heightPt: number };

function floating(block: DocxBlock | undefined): Floating | undefined {
  const item = block as (DocxBlock & Partial<Floating>) | undefined;
  return item?.anchor ? (item as DocxBlock & Floating) : undefined;
}

/** How close to its paragraph an object has to start to take the place of its first line. */
const LINE_PT = 14;

/**
 * Whether the floating objects of the next paragraph need another page. Text cannot stand
 * beside an object as wide as the column, so one without room below its paragraph takes the
 * paragraph, and whatever else hangs on it, along (#3722).
 */
export function floatsNeedPage(st: LayoutState, index: number): boolean {
  const { blocks } = st.doc;
  if (st.y <= st.marginTop + 0.01 || floating(blocks[index - 1])) return false;
  for (let at = index; ; at++) {
    const item = floating(blocks[at]);
    if (!item) return false;
    const { anchor, widthPt, heightPt } = item;
    const follows = /^(?:paragraph|line)$/.test(anchor.vertical?.relative ?? "paragraph");
    if (anchor.wrap === "none" || !follows || widthPt <= st.columnWidth * 0.9) continue;
    const top = st.y + (anchor.vertical?.offset ?? 0);
    const covers = top <= st.y + LINE_PT;
    if (top + heightPt > st.heightPt) return true;
    if (covers && top + heightPt + LINE_PT > st.bottomLimit) return true;
  }
}
