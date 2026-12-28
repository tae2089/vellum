import type { DocxAnchor } from "../docx-anchor.js";
import { columnLeft } from "../docx-columns.js";
import type { LayoutState } from "../docx-layout.js";
import type { DocxBlock, DocxPageSetup, DocxParsedDocument } from "../docx-types.js";
import { type EarlyFloat, EarlyFloats } from "./early-floats.js";

/** How one multi-column section came out of a layout pass. */
interface SectionOutcome {
  /** It ended on the page it started on. */
  fit: boolean;
  used: number;
  /** Everything stayed in the first column although the section could be shared. */
  uneven: boolean;
}

const PROBES = 7;
/** Less than this is a line or two, which Word leaves in one column as often as not. */
const MIN_HEIGHT = 30;
/** A section with more blocks than this cannot fit one page, so it is not probed. */
const MAX_BLOCKS = 200;

/**
 * Columns the line-by-line balancer leaves alone (unequal widths, shading, long tables) are
 * balanced by laying the section out again with a lower column foot (#3410, #3424). The key of
 * a section is the index of the section break that ends it.
 */
export class SectionFit {
  readonly outcomes = new Map<number, SectionOutcome>();
  private open?: { key: number; page: object; top: number };

  constructor(
    private readonly heights: ReadonlyMap<number, number> = new Map(),
    readonly early = new EarlyFloats(),
  ) {}

  /** Starts the section whose first block follows `after`. */
  begin(st: LayoutState, after: number) {
    const next = st.doc.blocks.findIndex((block, i) => i > after && block.kind === "sectionBreak");
    const key = next < 0 ? st.doc.blocks.length : next;
    this.open = st.columnCount < 2 ? undefined : { key, page: st.current, top: st.sectionTopY };
    const height = this.heights.get(key);
    if (this.open && height !== undefined)
      st.bottomLimit = Math.min(st.bottomLimit, st.sectionTopY + height);
  }

  end(st: LayoutState) {
    const open = this.open;
    this.open = undefined;
    if (!open) return;
    const second = columnLeft({ ...st, columnIndex: 1 }) - 0.5;
    const lines = st.current.lines.filter((line) => line.y >= open.top - 0.5);
    const cells = st.current.cells.filter((cell) => cell.y >= open.top - 0.5);
    this.outcomes.set(open.key, {
      fit: st.current === open.page,
      used: Math.max(st.sectionMaxY, st.y) - open.top,
      uneven: lines.length + cells.length > 1 && ![...lines, ...cells].some((i) => i.x >= second),
    });
  }
}

type Pass<T> = (doc: DocxParsedDocument, sections: SectionFit) => T;

/** The blocks of each section with columns, under the key of the break that ends it. */
function columnSections(doc: DocxParsedDocument) {
  const sections: Array<{ key: number; blocks: DocxBlock[]; setup: DocxPageSetup }> = [];
  let setup = doc.pageSetup;
  let start = 0;
  for (let key = 0; key <= doc.blocks.length; key++) {
    const block = doc.blocks[key];
    if (block && block.kind !== "sectionBreak") continue;
    const columns = (setup.columnCount ?? 1) > 1 || "columns" in setup;
    if (columns && key - start <= MAX_BLOCKS)
      sections.push({ key, blocks: doc.blocks.slice(start, key), setup });
    if (block?.kind === "sectionBreak") setup = block.pageSetup;
    start = key + 1;
  }
  return sections;
}

/**
 * The lowest column foot under which an uneven section still fits one page, probed on its
 * blocks alone; nothing if it is shared already or longer than a page.
 */
function lowestHeight<T extends { sections: SectionFit }>(
  alone: DocxParsedDocument,
  pass: Pass<T>,
): number | undefined {
  const key = alone.blocks.length;
  const probe = (height?: number) => {
    const heights = new Map(height === undefined ? [] : [[key, height]]);
    return pass(alone, new SectionFit(heights)).sections.outcomes.get(key);
  };
  const first = probe();
  if (!first?.fit || !first.uneven || first.used < MIN_HEIGHT) return undefined;
  let low = 0;
  let high = first.used;
  for (let i = 0; i < PROBES; i++) {
    const middle = (low + high) / 2;
    if (probe(middle)?.fit) high = middle;
    else low = middle;
  }
  return high;
}

/**
 * Finds how low the columns of each uneven section can go from the section alone, then lays the
 * document out once. The work added grows with those sections, not with the document.
 */
export function balanceSections<T extends { sections: SectionFit }>(
  doc: DocxParsedDocument,
  pass: Pass<T>,
  placed?: ReadonlyMap<DocxAnchor, EarlyFloat>,
): T {
  const heights = new Map<number, number>();
  for (const { key, blocks, setup } of columnSections(doc)) {
    const height = lowestHeight({ ...doc, blocks, pageSetup: setup }, pass);
    if (height !== undefined) heights.set(key, height);
  }
  return pass(doc, new SectionFit(heights, new EarlyFloats(placed)));
}
