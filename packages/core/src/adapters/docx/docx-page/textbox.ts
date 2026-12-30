import { layoutParagraphIntoLines } from "../docx-layout-extras.js";
import type { DocxLayoutPage, LayoutCell, LayoutLine, LayoutShape } from "../docx-layout-types.js";
import { type ParagraphFieldFrame, parseSingleRunBody } from "../docx-run-parser.js";
import { layoutDocxTable } from "../docx-table-layout.js";
import type {
  DocxImageBlock,
  DocxPageSetup,
  DocxParagraph,
  DocxRelationship,
  DocxRun,
  DocxTable,
} from "../docx-types.js";
import {
  getXmlAttr,
  matchTagBlocks,
  parseAlign,
  parseRunStyle,
  parseTabStops,
} from "../docx-xml.js";
import { resolveBodyFields } from "./body-fields.js";
import { contrastTextbox } from "./dark-page.js";
import { localizeMonths } from "./month-name.js";
import { snapLines, textboxGrid } from "./objects/textbox-grid.js";
import { expandGroup } from "./shape-group.js";
import { stackedContent } from "./stacked-textbox.js";
import { verticalContent } from "./vertical-textbox.js";

type Rels = ReadonlyMap<string, DocxRelationship>;

export const TABLE_MARK = "\uE00E";

/** What a text box says and how it sits in its shape (`wps:bodyPr`). */
export interface TextboxContent {
  paragraphs: DocxParagraph[];
  insets: { left: number; top: number; right: number; bottom: number };
  anchor: "t" | "ctr" | "b";
  /** `vert` of the box: the text runs down or up the shape. `sideways` turns Hangul too. */
  vertical?: { direction: "tbRl" | "btLr"; sideways: boolean };
  /** `wordArtVert`. */
  stacked?: boolean;
  /** `a:spAutoFit`: the shape is as tall as its text. */
  autoFit?: boolean;
  /** The XML of this box's own tables, in order, and what the body parser made of it (#2596). */
  tableXml: string[];
  tables?: DocxTable[];
}

/** Reads the picture of a run inside the box. */
type ReadPicture = (runXml: string) => DocxImageBlock | null;

/** Where the link around a run of a box goes, if it had one. */
function boxLink(run: string, rels?: Rels): string | undefined {
  const [, kind, value = ""] = /<w:boxLink (r:id|w:anchor)="([^"]*)"\/>/.exec(run) ?? [];
  if (kind === "w:anchor") return `#${value}`;
  return rels?.get(value)?.target;
}

function paragraphIndent(pPr: string): { indentLeft: number; firstLineIndent?: number } {
  const ind = matchTagBlocks(pPr, "w:ind")[0]?.header ?? "";
  const indentLeft = Math.max(
    0,
    (Number(getXmlAttr(ind, "w:left") ?? getXmlAttr(ind, "w:start")) || 0) / 20,
  );
  const firstLine = getXmlAttr(ind, "w:firstLine");
  const hanging = getXmlAttr(ind, "w:hanging");
  const firstLineIndent = firstLine
    ? (Number(firstLine) || 0) / 20
    : hanging
      ? -(Number(hanging) || 0) / 20
      : undefined;
  return { indentLeft, ...(firstLineIndent !== undefined ? { firstLineIndent } : {}) };
}

function paragraph(
  xml: string,
  color?: string,
  rels?: Rels,
  readPicture?: ReadPicture,
): DocxParagraph {
  const pPr = matchTagBlocks(xml, "w:pPr")[0]?.body ?? "";
  const spacing = matchTagBlocks(pPr, "w:spacing")[0]?.header ?? "";
  const points = (name: string) => (Number(getXmlAttr(spacing, name)) || 0) / 20;
  const runs: DocxRun[] = [];
  const fields: ParagraphFieldFrame[] = [];
  for (const run of matchTagBlocks(xml, "w:r")) {
    const rPr = matchTagBlocks(run.body, "w:rPr")[0]?.body ?? "";
    const style = parseRunStyle(
      rPr,
      color ? { headingLevel: null, color, colorSource: "shape" } : undefined,
    );
    parseSingleRunBody(run.body, style, boxLink(run.body, rels), () => runs, [], fields);
    const picture = run.body.includes("<a:blip") ? readPicture?.(run.full) : null;
    if (picture) runs.push({ text: "", style: { ...style, inline: picture } });
  }
  // Without explicit stops a tab moves to the next half inch.
  const tabs = runs.some((run) => run.text.includes("\t"))
    ? (parseTabStops(pPr) ??
      Array.from({ length: 16 }, (_, i) => ({ posPt: (i + 1) * 36, align: "left" as const })))
    : undefined;
  const hasNum = /<w:numPr\b/.test(pPr) && !/<w:numId\b[^>]*w:val="0"/.test(pPr);
  const offGrid = /<w:snapToGrid\b[^>]*w:val="(?:0|false|off)"/.test(pPr);
  return {
    ...(offGrid ? { offGrid } : {}),
    ...(tabs ? { tabs } : {}),
    ...(hasNum ? { listMarker: "•" } : {}),
    ...paragraphIndent(pPr),
    kind: "paragraph",
    headingLevel: null,
    align: parseAlign(getXmlAttr(matchTagBlocks(pPr, "w:jc")[0]?.header ?? "", "w:val")) ?? "left",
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
      if (text || run.style.inline) lines.at(-1)?.push({ ...run, text });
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
export function parseTextbox(
  wsp: string,
  color?: string,
  rels?: Rels,
  readPicture?: ReadPicture,
): TextboxContent | undefined {
  const content = matchTagBlocks(wsp, "w:txbxContent")[0]?.body;
  if (!content) return undefined;
  // Each table leaves a marker paragraph; the parsed tables are attached by the body parser.
  let body = content;
  const tableXml = matchTagBlocks(content, "w:tbl").map((table) => table.full);
  for (const [i, table] of tableXml.entries())
    body = body.replace(table, () => `<w:p><w:r><w:t>${TABLE_MARK}${i}</w:t></w:r></w:p>`);
  const paragraphs = matchTagBlocks(body, "w:p").flatMap((p) =>
    splitAtBreaks(paragraph(p.body, color, rels, readPicture)),
  );
  if (!paragraphs.some((p) => p.runs.length)) return undefined;
  const bodyPr = /<wps:bodyPr\b[^>]*>/.exec(wsp)?.[0] ?? "";
  const inset = (name: string, fallback: number) => {
    const emu = getXmlAttr(bodyPr, name);
    return (emu === null ? fallback : Number(emu) || 0) / 12700;
  };
  const anchor = getXmlAttr(bodyPr, "anchor");
  const vert = getXmlAttr(bodyPr, "vert");
  const turned = vert === "eaVert" || vert === "vert";
  const direction = vert === "vert270" ? "btLr" : turned ? "tbRl" : undefined;
  return {
    ...(direction ? { vertical: { direction, sideways: vert === "vert" } } : {}),
    // Letters stacked upright, one under the other.
    ...(vert === "wordArtVert" ? { stacked: true } : {}),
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

/** A saved height this far over the text is stale: Word saves the fitted one. */
const STALE_FIT = 0.7;

/** The height of an auto-fit box: grown to its text, or shrunk from a stale size (#3485). */
export function fittedHeight(textbox: TextboxContent, width: number, saved: number): number {
  const needed = autoFitHeight(textbox, width);
  return needed > 0 && needed < saved * STALE_FIT ? needed : Math.max(saved, needed);
}

/**
 * The height an auto-fit box needs, so the flow can make room for it. Its tables count once the
 * body parser has attached them.
 */
export function autoFitHeight(textbox: TextboxContent, width: number): number {
  // Vertical text grows sideways: the height of the shape stays.
  if (textbox.vertical) return 0;
  // The content is laid out on a scratch page: only where it ends matters.
  const page = { images: [] } as unknown as DocxLayoutPage;
  const shape = { x: 0, y: 0, width, height: 0 } as LayoutShape;
  textboxContent(page, shape, { ...textbox, anchor: "t", autoFit: true });
  return shape.height;
}

function textboxContent(
  page: DocxLayoutPage,
  shape: LayoutShape,
  textbox: TextboxContent,
  grid?: DocxPageSetup,
) {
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
    const para = block.listMarker && block.indentLeft < 14 ? { ...block, indentLeft: 14 } : block;
    const laid = layoutParagraphIntoLines(para, x, y, width);
    lines.push(...laid.lines);
    y += snapLines(laid.lines, laid.totalHeight, para, grid) + para.spaceAfter;
  }
  // Tables are only known now: the box still grows to show them.
  if (textbox.autoFit) shape.height = Math.max(shape.height, y + insets.bottom - shape.y);
  const free = shape.y + shape.height - insets.bottom - y;
  const shift = anchor === "ctr" ? free / 2 : anchor === "b" ? free : 0;
  for (const line of [...lines, ...cells.flatMap((cell) => cell.lines)]) line.y += shift;
  for (const cell of cells) cell.y += shift;
  return { lines, cells };
}

function hasPicture({ paragraphs, tableXml }: TextboxContent): boolean {
  return (
    paragraphs.some((p) => p.runs.some((run) => run.style.inline)) ||
    tableXml.some((table) => table.includes("<a:blip"))
  );
}

/** The lines and cells of a box: upright, turned a quarter, or its letters stacked. */
function boxContent(page: DocxLayoutPage, shape: LayoutShape, textbox: TextboxContent) {
  const upright = (box: LayoutShape, content: TextboxContent) => textboxContent(page, box, content);
  // Pictures are not turned: a vertical box that holds one stays upright, so that none is lost.
  const grid = () => textboxGrid(page.pageSetup, shape, textbox);
  if (hasPicture(textbox)) return textboxContent(page, shape, textbox, grid());
  if (textbox.stacked) return { lines: stackedContent(shape, textbox), cells: [] };
  if (textbox.vertical) return { lines: [], cells: verticalContent(shape, textbox, upright) };
  return textboxContent(page, shape, textbox, grid());
}

/** Wraps the text of every text box into lines inside its shape (#2594). */
export function layoutTextboxes(pages: DocxLayoutPage[], pageBackground?: string): void {
  for (const page of pages) {
    page.shapes = page.shapes.flatMap(expandGroup);
    // Listed with the pictures so that they are decoded, exported and found.
    page.images.push(...page.shapes.flatMap((shape) => shape.picture ?? []));
    for (const shape of page.shapes) {
      const own = (shape as LayoutShape & { textbox?: TextboxContent }).textbox;
      if (!own) continue;
      localizeMonths(own.paragraphs);
      const textbox = contrastTextbox(page, shape, own, pageBackground);
      const context = {
        pageNumber: page.displayPageNumber ?? page.pageIndex + 1,
        totalPages: pages.length,
        format: page.pageSetup?.pageNumberFormat,
      };
      const { lines, cells } = boxContent(page, shape, textbox);
      const resolve = (line: LayoutLine) => resolveBodyFields(line, context);
      shape.lines = lines.map(resolve);
      for (const cell of cells) cell.lines = cell.lines.map(resolve);
      if (cells.length) shape.cells = cells;
    }
  }
}
