import type { DocxHeaderFooterSet } from "../../docx-header-footer.js";
import { layoutParagraphIntoLines } from "../../docx-layout-extras.js";
import { paragraphSpacing } from "../../docx-para/keep-next.js";
import { layoutDocxTable } from "../../docx-table-layout.js";
import type { DocxBlock, DocxPageSetup, DocxTable } from "../../docx-types.js";

/** Which header or footer of a set a page shows. */
export type HeaderKind = "default" | "first" | "even";

export type HeaderBlocks = Partial<Record<HeaderKind, DocxBlock[]>>;

export function headerKind(
  set: DocxHeaderFooterSet | undefined,
  page: number,
  sectionPage: number,
): HeaderKind {
  if (sectionPage === 1 && set?.differentFirstPage) return "first";
  return page % 2 === 0 && set?.differentOddEven && set.blocks?.even ? "even" : "default";
}

function tableHeight(table: DocxTable, width: number, addSpacing?: boolean): number {
  let height = 0;
  layoutDocxTable(table, {
    startX: 0,
    contentWidth: width,
    marginTop: 0,
    bottomLimit: Number.MAX_SAFE_INTEGER,
    getY: () => height,
    setY: (y) => {
      height = y;
    },
    newPage: () => {},
    pushCell: () => {},
    recordLines: () => {},
    layoutParagraph: layoutParagraphIntoLines,
    addSpacing,
  });
  return height;
}

const measured = new WeakMap<DocxBlock[], Map<number, number>>();

/** How tall Word lays out a header or footer, empty paragraphs included (#3722). */
export function headerBlocksHeight(
  blocks: DocxBlock[],
  setup: DocxPageSetup,
  addSpacing = false,
): number {
  const width = Math.max(80, setup.widthPt - setup.marginLeft - setup.marginRight);
  const known = measured.get(blocks) ?? new Map<number, number>();
  measured.set(blocks, known);
  const cached = known.get(width);
  if (cached !== undefined) return cached;
  let height = 0;
  blocks.forEach((block, i) => {
    if (block.kind === "table") {
      if (!block.floating) height += tableHeight(block, width, addSpacing);
      return;
    }
    if (block.kind === "image" && !block.floating) height += block.heightPt;
    if (block.kind !== "paragraph" || block.frame) return;
    const previous = blocks[i - 1];
    const above =
      previous?.kind === "paragraph" && !addSpacing
        ? paragraphSpacing(previous, block, "after")
        : 0;
    height += Math.max(0, paragraphSpacing(block, previous, "before") - above);
    height += layoutParagraphIntoLines(block, 0, 0, width).totalHeight;
    height += paragraphSpacing(block, blocks[i + 1], "after");
  });
  known.set(width, height);
  return height;
}
