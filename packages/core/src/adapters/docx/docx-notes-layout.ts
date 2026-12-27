import type { DocxLayoutPage, LayoutLine } from "./docx-layout.js";
import { createEmptyDocxPage } from "./docx-layout-extras.js";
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

function wrapNotesToLines(
  notes: DocxFootnote[],
  contentWidth: number,
  displayLabels?: ReadonlyMap<string, string>,
): LayoutLine[] {
  const safeW = Math.max(80, contentWidth);
  const out: LayoutLine[] = [];
  for (const note of notes) {
    const label = displayLabels?.get(note.id) ?? note.id;
    const wrapped = wrapRuns([{ text: `[${label}] ${note.text}`, style: NOTE_FONT_STYLE }], safeW);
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
  const bottomLimit = setup.heightPt - setup.marginBottom;
  while (idx < remaining.length) {
    const contPage = createEmptyDocxPage(
      insertAfterIdx + 1 + inserted,
      setup.widthPt,
      setup.heightPt,
      setup,
    );
    const contTexts: string[] = [];
    let ny = setup.marginTop;
    contPage.footnoteDividerY = ny - 5;
    while (
      idx < remaining.length &&
      (ny + NOTE_LINE_HEIGHT <= bottomLimit || ny === setup.marginTop)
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
  const startY =
    totalHeight <= availableHeight ? Math.max(minStartY, bottomLimit - totalHeight) : minStartY;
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

function buildFootnotePagePlans(pages: DocxLayoutPage[], footnotes: DocxFootnote[]) {
  const fnById = new Map(footnotes.map((n) => [n.id, n]));
  const placedIds = new Set<string>();
  const plans: Array<{ pageIdx: number; notes: DocxFootnote[] }> = [];
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    if (!page) continue;
    const refs = collectPageFootnoteIds(page)
      .map((id) => fnById.get(id))
      .filter((n): n is DocxFootnote => Boolean(n));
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

/**
 * Places footnotes on the pages containing their `<w:footnoteReference>` (spilling cleanly onto
 * continuation pages when overflowing), places unreferenced footnotes on the last body page, and
 * appends endnotes at the end of the document.
 */
function replaceLabelsInBuffer(buf: string[] | undefined, labels: Map<string, string>): void {
  if (!buf) return;
  for (let b = 0; b < buf.length; b++) {
    let s = buf[b] ?? "";
    for (const [id, label] of labels) {
      if (id !== label) s = s.replaceAll(`[${id}]`, `[${label}]`);
    }
    buf[b] = s;
  }
}

function rewriteFootnoteRuns(
  lines: LayoutLine[],
  labels: Map<string, string>,
  nextSeq: () => number,
): void {
  for (const line of lines) {
    for (const run of line.runs) {
      if (!run.footnoteRefId || !run.text) continue;
      let label = labels.get(run.footnoteRefId);
      if (!label) {
        label = String(nextSeq());
        labels.set(run.footnoteRefId, label);
      }
      run.text = `[${label}]`;
    }
  }
}

function renumberFootnoteLabels(
  pages: DocxLayoutPage[],
  textBuffers: string[][],
  footnotes: DocxFootnote[],
): Map<string, string> {
  const labels = new Map<string, string>();
  let seq = 1;
  const nextSeq = () => seq++;
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    if (!page) continue;
    rewriteFootnoteRuns(page.lines, labels, nextSeq);
    for (const cell of page.cells) rewriteFootnoteRuns(cell.lines, labels, nextSeq);
    replaceLabelsInBuffer(textBuffers[i], labels);
  }
  for (const n of footnotes) {
    if (!labels.has(n.id)) labels.set(n.id, String(nextSeq()));
  }
  return labels;
}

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
  const fnLabels = renumberFootnoteLabels(pages, textBuffers, footnotes);
  const pagePlans = buildFootnotePagePlans(pages, footnotes);

  // Insert from highest index down so earlier page indices remain valid.
  for (let p = pagePlans.length - 1; p >= 0; p--) {
    const plan = pagePlans[p];
    const page = plan ? pages[plan.pageIdx] : undefined;
    const texts = plan ? textBuffers[plan.pageIdx] : undefined;
    if (!plan || !page || !texts) continue;
    const setup = page.pageSetup ?? defaultSetup;
    const contentWidth = Math.max(100, setup.widthPt - setup.marginLeft - setup.marginRight);
    const wrapped = wrapNotesToLines(plan.notes, contentWidth, fnLabels);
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

  if (endnotes.length > 0) {
    const lastSetup = pages.at(-1)?.pageSetup ?? defaultSetup;
    const contentWidth = Math.max(
      100,
      lastSetup.widthPt - lastSetup.marginLeft - lastSetup.marginRight,
    );
    spillNoteLines(
      pages,
      textBuffers,
      pages.length - 1,
      wrapNotesToLines(endnotes, contentWidth),
      lastSetup,
      textCursor,
      linkCounter,
      pushLineArtifacts,
    );
  }

  pages.forEach((page, i) => {
    page.pageIndex = i;
  });
}
