import { layoutParagraphIntoLines } from "../docx-layout-extras.js";
import type { DocxLayoutPage, LayoutLine, LayoutShape } from "../docx-layout-types.js";
import { type ParagraphFieldFrame, parseSingleRunBody } from "../docx-run-parser.js";
import type { DocxParagraph, DocxRun } from "../docx-types.js";
import {
  getXmlAttr,
  matchTagBlocks,
  parseAlign,
  parseRunStyle,
  parseTabStops,
} from "../docx-xml.js";
import { resolveBodyFields } from "./body-fields.js";
import { tableRows } from "./header-rich.js";
import { expandGroup } from "./shape-group.js";

/** What a text box says and how it sits in its shape (`wps:bodyPr`). */
export interface TextboxContent {
  paragraphs: DocxParagraph[];
  insets: { left: number; top: number; right: number; bottom: number };
  anchor: "t" | "ctr" | "b";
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
  // Table rows become lines with a tab stop at each cell; cell borders are not drawn.
  let body = content;
  for (const table of matchTagBlocks(content, "w:tbl"))
    body = body.replace(table.full, () =>
      tableRows(table.full.replace(/<w:tblBorders>[\s\S]*?<\/w:tblBorders>/, "")),
    );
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
    insets: {
      left: inset("lIns", 91440),
      top: inset("tIns", 45720),
      right: inset("rIns", 91440),
      bottom: inset("bIns", 45720),
    },
    anchor: anchor === "ctr" || anchor === "b" ? anchor : "t",
  };
}

function textboxLines(shape: LayoutShape, { paragraphs, insets, anchor }: TextboxContent) {
  const x = shape.x + insets.left;
  const width = Math.max(1, shape.width - insets.left - insets.right);
  const lines: LayoutLine[] = [];
  let y = shape.y + insets.top;
  for (const block of paragraphs) {
    y += block.spaceBefore;
    const laid = layoutParagraphIntoLines(block, x, y, width);
    lines.push(...laid.lines);
    y += laid.totalHeight + block.spaceAfter;
  }
  const free = shape.y + shape.height - insets.bottom - y;
  const shift = anchor === "ctr" ? free / 2 : anchor === "b" ? free : 0;
  for (const line of lines) line.y += shift;
  return lines;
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
      shape.lines = textboxLines(shape, textbox).map((line) => resolveBodyFields(line, context));
    }
  }
}
