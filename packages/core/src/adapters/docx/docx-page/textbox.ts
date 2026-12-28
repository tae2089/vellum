import { layoutParagraphIntoLines } from "../docx-layout-extras.js";
import type { DocxLayoutPage, LayoutCell, LayoutLine, LayoutShape } from "../docx-layout-types.js";
import { type ParagraphFieldFrame, parseSingleRunBody } from "../docx-run-parser.js";
import { layoutDocxTable } from "../docx-table-layout.js";
import type { DocxParagraph, DocxRun, DocxTable } from "../docx-types.js";
import {
  getXmlAttr,
  matchTagBlocks,
  parseAlign,
  parseRunStyle,
  parseTabStops,
} from "../docx-xml.js";
import { resolveBodyFields } from "./body-fields.js";
import { expandGroup } from "./shape-group.js";

const TABLE_MARK = "\uE00E";

/** What a text box says and how it sits in its shape (`wps:bodyPr`). */
export interface TextboxContent {
  paragraphs: DocxParagraph[];
  insets: { left: number; top: number; right: number; bottom: number };
  anchor: "t" | "ctr" | "b";
  /** `a:spAutoFit`: the shape is as tall as its text. */
  autoFit?: boolean;
  /** The XML of this box's own tables, in order, and what the body parser made of it (#2596). */
  tableXml: string[];
  tables?: DocxTable[];
}

function paragraph(xml: string, color?: string): DocxParagraph {
  const pPr = matchTagBlocks(xml, "w:pPr")[0]?.body ?? "";
  const spacing = matchTagBlocks(pPr, "w:spacing")[0]?.header ?? "";
  const points = (name: string) => (Number(getXmlAttr(spacing, name)) || 0) / 20;
  const runs: DocxRun[] = [];
  const fields: ParagraphFieldFrame[] = [];
  for (const run of matchTagBlocks(xml, "w:r")) {
    const rPr = matchTagBlocks(run.body, "w:rPr")[0]?.body ?? "";
    const style = parseRunStyle(rPr, color ? { headingLevel: null, color } : undefined);
    parseSingleRunBody(run.body, style, undefined, () => runs, [], fields);
  }
  // Without explicit stops a tab moves to the next half inch.
  const tabs = runs.some((run) => run.text.includes("\t"))
    ? (parseTabStops(pPr) ??
      Array.from({ length: 16 }, (_, i) => ({ posPt: (i + 1) * 36, align: "left" as const })))
    : undefined;
  return {
    ...(tabs ? { tabs } : {}),
    kind: "paragraph",
    headingLevel: null,
    align: parseAlign(getXmlAttr(matchTagBlocks(pPr, "w:jc")[0]?.header ?? "", "w:val")) ?? "left",
    indentLeft: 0,
    spaceBefore: points("w:before"),
    spaceAfter: points("w:after"),
    runs,
  };
}

/** A manual line break starts a new line, with its own tab positions. */
function splitAtBreaks(block: DocxParagraph): DocxParagraph[] {
  const lines: DocxRun[][] = [[]];
  for (const run of block.runs) {
    for (const [i, text] of run.text.split("\n").entries()) {
      if (i) lines.push([]);
      if (text) lines.at(-1)?.push({ ...run, text });
    }
  }
  return lines.map((runs, i) => ({
    ...block,
    runs,
    spaceBefore: i ? 0 : block.spaceBefore,
    spaceAfter: i === lines.length - 1 ? block.spaceAfter : 0,
  }));
}

/** Reads the paragraphs of a `wps:txbx`. */
/** `color` is the text color of the shape style, for runs that set none. */
export function parseTextbox(wsp: string, color?: string): TextboxContent | undefined {
  const content = matchTagBlocks(wsp, "w:txbxContent")[0]?.body;
  if (!content) return undefined;
  // Each table leaves a marker paragraph; the parsed tables are attached by the body parser.
  let body = content;
  const tableXml = matchTagBlocks(content, "w:tbl").map((table) => table.full);
  for (const [i, table] of tableXml.entries())
    body = body.replace(table, () => `<w:p><w:r><w:t>${TABLE_MARK}${i}</w:t></w:r></w:p>`);
  const paragraphs = matchTagBlocks(body, "w:p").flatMap((p) =>
    splitAtBreaks(paragraph(p.body, color)),
  );
  if (!paragraphs.some((p) => p.runs.length)) return undefined;
  const bodyPr = /<wps:bodyPr\b[^>]*>/.exec(wsp)?.[0] ?? "";
  const inset = (name: string, fallback: number) => {
    const emu = getXmlAttr(bodyPr, name);
    return (emu === null ? fallback : Number(emu) || 0) / 12700;
  };
  const anchor = getXmlAttr(bodyPr, "anchor");
  return {
    paragraphs,
    tableXml,
    insets: {
      left: inset("lIns", 91440),
      top: inset("tIns", 45720),
      right: inset("rIns", 91440),
      bottom: inset("bIns", 45720),
    },
    anchor: anchor === "ctr" || anchor === "b" ? anchor : "t",
    ...(wsp.includes("<a:spAutoFit") ? { autoFit: true } : {}),
  };
}

/** Lays a table of the box out like a body table, keeping its cells with the shape. */
function placeTable(
  page: DocxLayoutPage,
  table: DocxTable,
  cells: LayoutCell[],
  box: { x: number; y: number; width: number },
): number {
  let y = box.y;
  layoutDocxTable(table, {
    startX: box.x,
    contentWidth: box.width,
    marginTop: box.y,
    // The box clips what does not fit; its table does not move to another page.
    bottomLimit: Number.MAX_SAFE_INTEGER,
    getY: () => y,
    setY: (next) => {
      y = next;
    },
    newPage: () => {},
    pushCell: (cell) => cells.push(cell),
    pushImage: (image) => page.images.push(image),
    recordLines: () => {},
    layoutParagraph: layoutParagraphIntoLines,
  });
  return y;
}

/** The height an auto-fit box needs for its paragraphs, so the flow can make room for it. */
export function autoFitHeight({ paragraphs, insets }: TextboxContent, width: number): number {
  const inner = Math.max(1, width - insets.left - insets.right);
  return paragraphs.reduce((sum, block) => {
    if (block.runs[0]?.text.startsWith(TABLE_MARK)) return sum;
    const laid = layoutParagraphIntoLines(block, 0, 0, inner);
    return sum + block.spaceBefore + laid.totalHeight + block.spaceAfter;
  }, insets.top + insets.bottom);
}

function textboxContent(page: DocxLayoutPage, shape: LayoutShape, textbox: TextboxContent) {
  const { paragraphs, insets, anchor, tables = [] } = textbox;
  const x = shape.x + insets.left;
  const width = Math.max(1, shape.width - insets.left - insets.right);
  const lines: LayoutLine[] = [];
  const cells: LayoutCell[] = [];
  let y = shape.y + insets.top;
  for (const block of paragraphs) {
    const mark = block.runs[0]?.text;
    if (mark?.startsWith(TABLE_MARK)) {
      const table = tables[Number(mark.slice(1))];
      if (table) y = placeTable(page, table, cells, { x, y, width });
      continue;
    }
    y += block.spaceBefore;
    const laid = layoutParagraphIntoLines(block, x, y, width);
    lines.push(...laid.lines);
    y += laid.totalHeight + block.spaceAfter;
  }
  // Tables are only known now: the box still grows to show them.
  if (textbox.autoFit) shape.height = Math.max(shape.height, y + insets.bottom - shape.y);
  const free = shape.y + shape.height - insets.bottom - y;
  const shift = anchor === "ctr" ? free / 2 : anchor === "b" ? free : 0;
  for (const line of [...lines, ...cells.flatMap((cell) => cell.lines)]) line.y += shift;
  for (const cell of cells) cell.y += shift;
  return { lines, cells };
}

/** Wraps the text of every upright text box into lines inside its shape (#2594). */
export function layoutTextboxes(pages: DocxLayoutPage[]): void {
  for (const page of pages) {
    page.shapes = page.shapes.flatMap(expandGroup);
    for (const shape of page.shapes) {
      const textbox = (shape as LayoutShape & { textbox?: TextboxContent }).textbox;
      if (!textbox || shape.rot || shape.vertical) continue;
      const context = {
        pageNumber: page.displayPageNumber ?? page.pageIndex + 1,
        totalPages: pages.length,
        format: page.pageSetup?.pageNumberFormat,
      };
      const { lines, cells } = textboxContent(page, shape, textbox);
      shape.lines = lines.map((line) => resolveBodyFields(line, context));
      if (cells.length) shape.cells = cells;
    }
  }
}
