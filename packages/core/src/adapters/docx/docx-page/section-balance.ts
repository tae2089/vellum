import { columnLeft } from "../docx-columns.js";
import type { LayoutState } from "../docx-layout.js";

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

/**
 * Columns the line-by-line balancer leaves alone (unequal widths, shading, long tables) are
 * balanced by laying the section out again with a lower column foot (#3410, #3424). The key of
 * a section is the index of the section break that ends it.
 */
export class SectionFit {
  readonly outcomes = new Map<number, SectionOutcome>();
  private open?: { key: number; page: object; top: number };

  constructor(private readonly heights: ReadonlyMap<number, number> = new Map()) {}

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

/** Lays out again, lowering the foot of each uneven section as far as it still fits its page. */
export function balanceSections<T extends { sections: SectionFit }>(
  pass: (sections: SectionFit) => T,
): T {
  let result = pass(new SectionFit());
  const heights = new Map<number, number>();
  for (const [key, first] of [...result.sections.outcomes]) {
    if (!first.fit || !first.uneven || first.used < MIN_HEIGHT) continue;
    let low = 0;
    let high = first.used;
    for (let i = 0; i < PROBES; i++) {
      const middle = (low + high) / 2;
      const probe = pass(new SectionFit(new Map(heights).set(key, middle)));
      if (probe.sections.outcomes.get(key)?.fit) high = middle;
      else low = middle;
    }
    heights.set(key, high);
    result = pass(new SectionFit(heights));
  }
  return result;
}
