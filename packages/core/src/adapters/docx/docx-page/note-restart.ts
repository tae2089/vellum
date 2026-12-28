import type { DocxLayoutPage, LayoutLine } from "../docx-layout-types.js";
import { estimateTextWidth } from "../docx-metrics.js";
import { formatNumValue } from "../docx-numbering-fmt.js";
import type { DocxFootnote } from "../docx-types.js";
import type { NoteSetup } from "./note-settings.js";

/** The footnotes already numbered on each page. */
export type PageNotes = WeakMap<DocxLayoutPage, string[]>;

/**
 * With `numRestart="eachPage"` a reference is numbered where it lands. The note keeps the
 * same label, so the list at the foot of the page agrees (#2611).
 */
export function restartNoteNumbers(
  line: LayoutLine,
  page: DocxLayoutPage,
  setup: NoteSetup,
  notes: DocxFootnote[] | undefined,
  numbered: PageNotes,
): LayoutLine {
  if (!setup.footnoteEachPage || !line.runs.some((run) => run.footnoteRefId)) return line;
  const onPage = numbered.get(page) ?? [];
  numbered.set(page, onPage);
  let shift = 0;
  const runs = line.runs.map((run) => {
    const id = run.footnoteRefId;
    const x = run.x + shift;
    // A custom mark is literal text, not a number.
    if (!id || !/^\[.*\]$/.test(run.text)) return { ...run, x };
    if (!onPage.includes(id)) onPage.push(id);
    const number = (setup.footnoteStart ?? 1) + onPage.indexOf(id);
    const text = `[${formatNumValue(number, setup.footnoteFormat ?? "decimal")}]`;
    const note = notes?.find((candidate) => candidate.id === id);
    if (note) note.label = text;
    const width = estimateTextWidth(text, run.style);
    shift += width - run.width;
    return { ...run, x, text, width };
  });
  return { ...line, runs, width: line.width + shift };
}
