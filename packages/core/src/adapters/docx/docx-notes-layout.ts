import type { DocxLayoutPage, LayoutLine } from "./docx-layout.js";
import { createEmptyDocxPage } from "./docx-layout-extras.js";
import type { NoteSetup } from "./docx-page/note-settings.js";
import { noteOnPage } from "./docx-page/note-text.js";
import { type GridNote, pushNoteCells, wrapGridNote } from "./docx-page/notes/grid.js";
import { continuedNumber, noteFields, numberedPush } from "./docx-page/notes/page-numbers.js";
import type { DocxFootnote, DocxPageSetup, DocxRunStyle } from "./docx-types.js";
import { wrapRuns } from "./docx-wrap.js";

const NOTE_GAP = 12;
const NOTE_LINE_HEIGHT = 12.5;
const NOTE_FONT_STYLE: DocxRunStyle = {
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  fontSize: 9,
  color: "#475569",
  highlight: null,
  fontFamily: "sans-serif",
};

function wrapNotesToLines(notes: DocxFootnote[], contentWidth: number): LayoutLine[] {
  const safeW = Math.max(80, contentWidth);
  const out: LayoutLine[] = [];
  for (const note of notes) {
    const label = note.label ?? `[${note.id}]`;
    const prefix =
      note.label && !label.startsWith("[") && note.text.startsWith(label) ? "" : `${label} `;
    const { grid } = note as GridNote;
    if (grid) {
      out.push(...wrapGridNote(grid, prefix, NOTE_FONT_STYLE, safeW, NOTE_LINE_HEIGHT));
      continue;
    }
    const wrapped = wrapRuns(
      note.runs
        ? [{ text: prefix, style: NOTE_FONT_STYLE }, ...note.runs]
        : [{ text: prefix + note.text, style: NOTE_FONT_STYLE }],
      safeW,
    );
    for (const entry of wrapped) {
      out.push({
        x: 0,
        y: 0,
        width: entry.width,
        height: NOTE_LINE_HEIGHT,
        align: "left",
        runs: entry.runs,
      });
    }
  }
  return out;
}

export function measureFootnote(note: DocxFootnote, width: number, first: boolean): number {
  return (first ? NOTE_GAP : 0) + wrapNotesToLines([note], width).length * NOTE_LINE_HEIGHT;
}

function collectPageFootnoteIds(page: DocxLayoutPage): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  const scanLines = (lines: LayoutLine[]) => {
    for (const line of lines) {
      for (const run of line.runs) {
        if (run.footnoteRefId && !seen.has(run.footnoteRefId)) {
          seen.add(run.footnoteRefId);
          ids.push(run.footnoteRefId);
        }
      }
    }
  };
  scanLines(page.lines);
  for (const cell of page.cells) scanLines(cell.lines);
  return ids;
}

function computeBodyBottomY(page: DocxLayoutPage, marginTop: number): number {
  let maxBottom = marginTop;
  for (const line of page.lines) maxBottom = Math.max(maxBottom, line.y + line.height);
  for (const cell of page.cells) maxBottom = Math.max(maxBottom, cell.y + cell.height);
  for (const img of page.images) maxBottom = Math.max(maxBottom, img.y + img.height);
  for (const shape of page.shapes) maxBottom = Math.max(maxBottom, shape.y + shape.height);
  for (const ch of page.charts ?? []) maxBottom = Math.max(maxBottom, ch.y + ch.height);
  return maxBottom;
}

function pushNoteLineOnPage(
  page: DocxLayoutPage,
  texts: string[],
  template: LayoutLine,
  marginLeft: number,
  y: number,
  textCursor: { value: number },
  linkCounter: { value: number },
  pushLineArtifacts: (
    p: DocxLayoutPage,
    l: LayoutLine,
    c: { value: number },
    lc: { value: number },
  ) => string,
): void {
  const positioned: LayoutLine = { ...template, x: marginLeft, y };
  page.lines.push(positioned);
  pushNoteCells(page, positioned);
  texts.push(pushLineArtifacts(page, positioned, textCursor, linkCounter));
}

function spillNoteLines(
  targetPages: DocxLayoutPage[],
  targetTexts: string[][],
  insertAfterIdx: number,
  remaining: LayoutLine[],
  setup: DocxPageSetup,
  textCursor: { value: number },
  linkCounter: { value: number },
  pushLineArtifacts: (
    p: DocxLayoutPage,
    l: LayoutLine,
    c: { value: number },
    lc: { value: number },
  ) => string,
): number {
  let inserted = 0;
  let idx = 0;
  while (idx < remaining.length) {
    const contPage = createEmptyDocxPage(
      insertAfterIdx + 1 + inserted,
      setup.widthPt,
      setup.heightPt,
      setup,
    );
    contPage.bodyMargins = targetPages[insertAfterIdx]?.bodyMargins;
    contPage.displayPageNumber = continuedNumber(targetPages[insertAfterIdx], inserted + 1);
    const body = { ...setup, ...contPage.bodyMargins };
    const contTexts: string[] = [];
    let ny = body.marginTop;
    contPage.footnoteDividerY = ny - 5;
    while (
      idx < remaining.length &&
      (ny + NOTE_LINE_HEIGHT <= setup.heightPt - body.marginBottom || ny === body.marginTop)
    ) {
      const line = remaining[idx++];
      if (line) {
        pushNoteLineOnPage(
          contPage,
          contTexts,
          line,
          setup.marginLeft,
          ny,
          textCursor,
          linkCounter,
          pushLineArtifacts,
        );
      }
      ny += NOTE_LINE_HEIGHT;
    }
    targetPages.splice(insertAfterIdx + 1 + inserted, 0, contPage);
    targetTexts.splice(insertAfterIdx + 1 + inserted, 0, contTexts);
    inserted += 1;
  }
  return inserted;
}

function placeNotesOnPage(
  page: DocxLayoutPage,
  texts: string[],
  noteLines: LayoutLine[],
  setup: DocxPageSetup,
  textCursor: { value: number },
  linkCounter: { value: number },
  pushLineArtifacts: (
    p: DocxLayoutPage,
    l: LayoutLine,
    c: { value: number },
    lc: { value: number },
  ) => string,
): LayoutLine[] {
  const bottomLimit = setup.heightPt - setup.marginBottom;
  const bodyBottomY = computeBodyBottomY(page, setup.marginTop);
  const minStartY = Math.max(setup.marginTop, bodyBottomY + NOTE_GAP);
  const availableHeight = bottomLimit - minStartY;
  const totalHeight = noteLines.length * NOTE_LINE_HEIGHT;
  if (availableHeight < NOTE_LINE_HEIGHT) return noteLines;

  const fitCount =
    totalHeight <= availableHeight
      ? noteLines.length
      : Math.max(1, Math.floor(availableHeight / NOTE_LINE_HEIGHT));
  const beneathText = (setup as NoteSetup).footnoteBeneathText;
  const startY =
    totalHeight <= availableHeight && !beneathText
      ? Math.max(minStartY, bottomLimit - totalHeight)
      : minStartY;
  page.footnoteDividerY = startY - 5;
  let ny = startY;
  for (let i = 0; i < fitCount; i++) {
    const line = noteLines[i];
    if (line) {
      pushNoteLineOnPage(
        page,
        texts,
        line,
        setup.marginLeft,
        ny,
        textCursor,
        linkCounter,
        pushLineArtifacts,
      );
    }
    ny += NOTE_LINE_HEIGHT;
  }
  return noteLines.slice(fitCount);
}

/** Endnotes follow the text, above any footnotes of the page; returns what does not fit (#2612). */
function placeEndnotesAfterBody(
  page: DocxLayoutPage,
  texts: string[],
  lines: LayoutLine[],
  setup: DocxPageSetup,
  bodyEnd: number,
  textCursor: { value: number },
  linkCounter: { value: number },
  pushLineArtifacts: (
    p: DocxLayoutPage,
    l: LayoutLine,
    c: { value: number },
    lc: { value: number },
  ) => string,
): LayoutLine[] {
  const limit = page.footnoteDividerY ?? setup.heightPt - setup.marginBottom;
  const top = Math.max(setup.marginTop, bodyEnd) + NOTE_GAP;
  const fit = Math.max(0, Math.min(lines.length, Math.floor((limit - top) / NOTE_LINE_HEIGHT)));
  if (fit) page.footnoteDividerY ??= top - 5;
  for (const [i, line] of lines.slice(0, fit).entries()) {
    const y = top + i * NOTE_LINE_HEIGHT;
    pushNoteLineOnPage(
      page,
      texts,
      line,
      setup.marginLeft,
      y,
      textCursor,
      linkCounter,
      pushLineArtifacts,
    );
  }
  return lines.slice(fit);
}

function buildFootnotePagePlans(pages: DocxLayoutPage[], footnotes: DocxFootnote[]) {
  const fnById = new Map(footnotes.map((n) => [n.id, n]));
  const placedIds = new Set<string>();
  const plans: Array<{ pageIdx: number; notes: DocxFootnote[] }> = [];
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    if (!page) continue;
    // Body lines and table cells are scanned separately, so restore document order (#2631).
    const refs = collectPageFootnoteIds(page)
      .map((id) => fnById.get(id))
      .filter((n): n is DocxFootnote => Boolean(n))
      .sort((a, b) => footnotes.indexOf(a) - footnotes.indexOf(b));
    for (const r of refs) placedIds.add(r.id);
    if (refs.length > 0) plans.push({ pageIdx: i, notes: refs });
  }
  const unplaced = footnotes.filter((n) => !placedIds.has(n.id));
  if (unplaced.length > 0) {
    const lastIdx = pages.length - 1;
    const existing = plans.find((p) => p.pageIdx === lastIdx);
    if (existing) existing.notes.push(...unplaced);
    else plans.push({ pageIdx: lastIdx, notes: unplaced });
  }
  return plans;
}

function appendEndnotes(
  pages: DocxLayoutPage[],
  textBuffers: string[][],
  defaultSetup: DocxPageSetup,
  endnotes: DocxFootnote[],
  body: { bodyPages: number; bodyEnd: number },
  textCursor: { value: number },
  linkCounter: { value: number },
  pushLineArtifacts: (
    p: DocxLayoutPage,
    l: LayoutLine,
    c: { value: number },
    lc: { value: number },
  ) => string,
): void {
  const last = pages[body.bodyPages - 1];
  if (!last || !endnotes.length) return;
  const setup = { ...(last.pageSetup ?? defaultSetup), ...last.bodyMargins };
  const contentWidth = Math.max(100, setup.widthPt - setup.marginLeft - setup.marginRight);
  let lines = wrapNotesToLines(endnotes.map(noteFields), contentWidth);
  // Each endnote line is numbered by the page it lands on (#3545).
  const push = numberedPush(pushLineArtifacts, pages, setup.pageNumberFormat);
  // Footnotes that continue on later pages come first; endnotes then follow them there.
  if (pages.length === body.bodyPages) {
    const texts = textBuffers[body.bodyPages - 1] ?? [];
    lines = placeEndnotesAfterBody(
      last,
      texts,
      lines,
      setup,
      body.bodyEnd,
      textCursor,
      linkCounter,
      push,
    );
  }
  spillNoteLines(pages, textBuffers, pages.length - 1, lines, setup, textCursor, linkCounter, push);
}

/**
 * Places footnotes on the pages containing their `<w:footnoteReference>` (spilling cleanly onto
 * continuation pages when overflowing), places unreferenced footnotes on the last body page, and
 * appends endnotes at the end of the document.
 */
export function layoutDocxFootnotesAndEndnotes(
  pages: DocxLayoutPage[],
  textBuffers: string[][],
  defaultSetup: DocxPageSetup,
  footnotes: DocxFootnote[],
  endnotes: DocxFootnote[],
  textCursor: { value: number },
  linkCounter: { value: number },
  pushLineArtifacts: (
    p: DocxLayoutPage,
    l: LayoutLine,
    c: { value: number },
    lc: { value: number },
  ) => string,
): void {
  if (pages.length === 0) return;
  const pagePlans = buildFootnotePagePlans(pages, footnotes);
  // Where the body ends, before footnotes take the bottom of the page.
  const lastPage = pages.at(-1);
  const bodyPages = pages.length;
  const bodyEnd = lastPage ? computeBodyBottomY(lastPage, 0) : 0;

  // Insert from highest index down so earlier page indices remain valid.
  for (let p = pagePlans.length - 1; p >= 0; p--) {
    const plan = pagePlans[p];
    const page = plan ? pages[plan.pageIdx] : undefined;
    const texts = plan ? textBuffers[plan.pageIdx] : undefined;
    if (!plan || !page || !texts) continue;
    const setup = { ...(page.pageSetup ?? defaultSetup), ...page.bodyMargins };
    const contentWidth = Math.max(100, setup.widthPt - setup.marginLeft - setup.marginRight);
    const number = page.displayPageNumber ?? page.pageIndex + 1;
    const wrapped = wrapNotesToLines(
      plan.notes.map((note) => noteOnPage(note, number, pages.length, setup.pageNumberFormat)),
      contentWidth,
    );
    const overflow = placeNotesOnPage(
      page,
      texts,
      wrapped,
      setup,
      textCursor,
      linkCounter,
      pushLineArtifacts,
    );
    if (overflow.length > 0) {
      spillNoteLines(
        pages,
        textBuffers,
        plan.pageIdx,
        overflow,
        setup,
        textCursor,
        linkCounter,
        pushLineArtifacts,
      );
    }
  }

  const push = pushLineArtifacts;
  appendEndnotes(
    pages,
    textBuffers,
    defaultSetup,
    endnotes,
    { bodyPages, bodyEnd },
    textCursor,
    linkCounter,
    push,
  );

  pages.forEach((page, i) => {
    page.pageIndex = i;
  });
}
