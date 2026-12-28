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
  /** The page it ended on. */
  last: number;
  /** The column foot that would share the last page of a longer section. */
  tail?: Tail;
}

interface Tail {
  page: number;
  height: number;
}

/** Room for the line the columns cannot split evenly. */
const TAIL_SLACK = 14;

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
    private readonly tails: ReadonlyMap<number, Tail> = new Map(),
  ) {}

  /** A page has begun: its early objects, and the foot of a last page to be shared (#3716). */
  newPage(st: LayoutState) {
    this.early.apply(st.current);
    const tail = this.open && this.tails.get(this.open.key);
    if (tail?.page === st.current.pageIndex)
      st.bottomLimit = Math.min(st.bottomLimit, st.sectionTopY + tail.height);
  }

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
      last: st.current.pageIndex,
      ...(st.current === open.page ? {} : { tail: lastPageTail(st) }),
    });
  }
}

/** How high each column of the last page would be with its content shared, if it is not. */
function lastPageTail(st: LayoutState): Tail | undefined {
  const items = [...st.current.lines, ...st.current.cells].filter(
    (item) => item.y >= st.sectionTopY - 0.5,
  );
  const lefts = Array.from({ length: st.columnCount }, (_, columnIndex) =>
    columnLeft({ ...st, columnIndex }),
  );
  const feet = lefts.map((left, i) => {
    const right = lefts[i + 1] ?? Number.POSITIVE_INFINITY;
    const own = items.filter((item) => item.x >= left - 0.5 && item.x < right - 0.5);
    return Math.max(0, ...own.map((item) => item.y + item.height - st.sectionTopY));
  });
  // Columns within two lines of each other are shared already.
  if (Math.max(...feet) - Math.min(...feet) <= 2 * TAIL_SLACK) return undefined;
  const height = feet.reduce((sum, foot) => sum + foot, 0) / feet.length + TAIL_SLACK;
  return { page: st.current.pageIndex, height };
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
  const lay = (tails?: ReadonlyMap<number, Tail>) =>
    pass(doc, new SectionFit(heights, new EarlyFloats(placed), tails));
  return shareLastPages(lay);
}

/** Lays out once more for the long sections whose last page is uneven; else the first stands. */
function shareLastPages<T extends { sections: SectionFit }>(
  lay: (tails?: ReadonlyMap<number, Tail>) => T,
): T {
  const first = lay();
  const tails = new Map<number, Tail>();
  for (const [key, { tail }] of first.sections.outcomes) if (tail) tails.set(key, tail);
  if (!tails.size) return first;
  const second = lay(tails);
  // Sharing must not push anything onto a further page.
  const kept = [...tails].every(
    ([key, tail]) => second.sections.outcomes.get(key)?.last === tail.page,
  );
  return kept ? second : first;
}
