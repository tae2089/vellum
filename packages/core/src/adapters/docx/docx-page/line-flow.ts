import { columnLeft } from "../docx-columns.js";
import type { LayoutState } from "../docx-layout.js";
import { layoutParagraphIntoLines, pushLineArtifacts } from "../docx-layout-extras.js";
import type { DocxLayoutPage, LayoutLine } from "../docx-layout-types.js";
import { rememberStyle } from "../docx-page-fields.js";
import { linesBeforeBreak } from "../docx-para/widow-control.js";
import type { DocxParagraph } from "../docx-types.js";
import { type FieldContext, resolveBodyFields } from "./body-fields.js";
import { remainingParagraph } from "./column-reflow.js";
import { snapToGrid } from "./doc-grid.js";
import { floatSegments } from "./float-segments.js";
import { restartNoteNumbers } from "./note-restart.js";
import type { NoteSetup } from "./note-settings.js";

/** The part of a paragraph in one column of one page. */
export interface Fragment {
  page: DocxLayoutPage;
  left: number;
  width: number;
  top: number;
  bottom: number;
}

function extend(fragments: Fragment[], st: LayoutState, height: number) {
  const left = columnLeft(st);
  const last = fragments.at(-1);
  if (last?.page === st.current && last.left === left) last.bottom = st.y + height;
  else
    fragments.push({
      page: st.current,
      left,
      width: st.columnWidth,
      top: st.y,
      bottom: st.y + height,
    });
}

interface Queue {
  lines: LayoutLine[];
  next: number;
  x: number;
  width: number;
  started: boolean;
}

/** The numbers a page field on the current page shows. */
export function fieldContext(st: LayoutState): FieldContext {
  return {
    pageNumber: st.displayPageNumber,
    totalPages: st.totalPages,
    format: st.pageSetup.pageNumberFormat,
  };
}

/** Fills in what only the page a line lands on can tell: note numbers and page fields. */
export function resolveLine(st: LayoutState, placed: LayoutLine): LayoutLine {
  const setup = st.pageSetup as NoteSetup;
  const noted = restartNoteNumbers(placed, st.current, setup, st.doc.footnotes, st.pageNotes);
  return resolveBodyFields(noted, fieldContext(st));
}

function place(st: LayoutState, block: DocxParagraph, placed: LayoutLine) {
  const line = resolveLine(st, placed);
  rememberStyle(st.current, block);
  st.balance.record(st, line, block);
  st.current.lines.push(line);
  st.curTexts.push(pushLineArtifacts(st.current, line, st.textCursor, st.linkCounter));
}

/** Wraps what is left of the paragraph again for a stretch of another width. */
function rewrap(queue: Queue, block: DocxParagraph, x: number, y: number, width: number): Queue {
  const rest = queue.lines.slice(queue.next);
  const paragraph = queue.next ? remainingParagraph(block, rest) : block;
  const lines = layoutParagraphIntoLines(paragraph, x, y, width).lines;
  if (lines[0]) lines[0].joinBefore = rest[0]?.joinBefore;
  return { lines, next: 0, x, width, started: queue.started };
}

function addOutline(st: LayoutState, block: DocxParagraph) {
  if (block.headingLevel === null) return;
  st.outline.push({
    title: block.runs.map((r) => r.text).join(""),
    pageIndex: st.current.pageIndex,
    children: [],
  });
}

/** Fills one row, a line in each free stretch, and moves below it. */
function fillRow(
  st: LayoutState,
  block: DocxParagraph,
  queue: Queue,
  segments: Array<{ x: number; width: number }>,
  fragments: Fragment[],
): Queue {
  let current = queue;
  let rowHeight = 0;
  for (const segment of segments) {
    if (current.next >= current.lines.length) break;
    if (Math.abs(segment.width - current.width) > 0.01)
      current = rewrap(current, block, segment.x, st.y, segment.width);
    const laid = current.lines[current.next++];
    if (!laid) break;
    laid.height = snapToGrid(laid.height, st.pageSetup, block.lineSpacing);
    if (!current.started) addOutline(st, block);
    current.started = true;
    const x = segment.x + (laid.x - current.x);
    const unnumbered = block.suppressLineNumbers ? { unnumbered: true } : {};
    place(st, block, { ...laid, ...unnumbered, x, y: st.y, columnX: columnLeft(st) });
    rowHeight = Math.max(rowHeight, laid.height);
  }
  if (rowHeight) extend(fragments, st, rowHeight);
  st.y += rowHeight;
  return current;
}

/** The line the paragraph breaks before to keep two lines together; -1 when it all fits. */
function breakLine(st: LayoutState, block: DocxParagraph, queue: Queue): number {
  if (block.widowControl === false) return -1;
  const rest = queue.lines.slice(queue.next);
  let y = st.y;
  let fit = 0;
  for (const { height } of rest) {
    y += height;
    if (y > st.bottomLimit + 0.01) break;
    fit++;
  }
  if (fit === rest.length) return -1;
  return queue.next + linesBeforeBreak(fit, rest.length);
}

/**
 * Places the wrapped lines of a paragraph, wrapping again wherever the space changes: a
 * column of another width (#2900) or a floating object beside part of the text (#2934).
 */
export function emitLaidLines(
  st: LayoutState,
  block: DocxParagraph,
  lines: LayoutLine[],
  x: number,
  width: number,
  advance: (st: LayoutState) => void,
): Fragment[] {
  const fragments: Fragment[] = [];
  let stop = -1;
  let queue: Queue = { lines, next: 0, x, width, started: false };
  let page: DocxLayoutPage | undefined;
  while (queue.next < queue.lines.length) {
    if (page !== st.current || queue.lines !== lines) {
      page = st.current;
      stop = breakLine(st, block, queue);
    }
    if (stop === queue.next && st.y > st.marginTop + 0.01) {
      stop = -1;
      advance(st);
      continue;
    }
    const line = queue.lines[queue.next];
    line.height = snapToGrid(line.height, st.pageSetup, block.lineSpacing);
    st.noteSpace.fitLine(st, line, () => advance(st));
    const drop = st.y < st.dropCapBottomY ? st.dropCapIndentX : 0;
    const left = columnLeft(st) + drop;
    const row = floatSegments(st.current, st.y, line.height, left, st.columnWidth - drop);
    if (!row.segments.length) {
      st.y = row.below;
      continue;
    }
    queue = fillRow(st, block, queue, row.segments, fragments);
  }
  return fragments;
}
