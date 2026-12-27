import { formatNumValue } from "./docx-numbering-fmt.js";
import type { DocxBlock, DocxFootnote, DocxPageSetup, DocxRun } from "./docx-types.js";

function createLabeler(notes: DocxFootnote[]) {
  const byId = new Map(notes.map((note) => [note.id, note]));
  const used = new Map<string, DocxFootnote>();
  let sequence = 0;
  return {
    used,
    apply(id: string, run: DocxRun, next: DocxRun | undefined, format = "decimal") {
      const note = byId.get(id);
      if (!note) return;
      // A custom mark is literal text after the reference. Keep the ID on
      // the visible glyph so wrapping cannot drop the anchor.
      const code = run.text ? undefined : next?.text.codePointAt(0);
      const mark = code === undefined ? undefined : String.fromCodePoint(code);
      if (mark && next) next.text = next.text.slice(mark.length);
      if (!used.has(id)) {
        const label = mark ?? `[${formatNumValue(++sequence, format)}]`;
        if (label !== `[${id}]`) note.label = label;
        used.set(id, note);
      }
      run.text = note.label ?? `[${id}]`;
    },
  };
}

/** Resolve labels before measuring runs, building text spans or indexing text. */
export function labelDocxNotes(
  blocks: DocxBlock[],
  setup: DocxPageSetup,
  parts: { footnotes?: DocxFootnote[]; endnotes?: DocxFootnote[] },
): void {
  if (!parts.footnotes && !parts.endnotes) return;
  const foot = createLabeler(parts.footnotes ?? []);
  const end = createLabeler(parts.endnotes ?? []);
  let section = setup;
  function visit(runs: DocxRun[]) {
    for (const [i, run] of runs.entries()) {
      if (run.footnoteRefId)
        foot.apply(run.footnoteRefId, run, runs[i + 1], section.footnoteFormat);
      if (run.endnoteRefId) end.apply(run.endnoteRefId, run, runs[i + 1], section.endnoteFormat);
    }
  }
  for (const block of blocks) {
    if (block.kind === "sectionBreak") section = block.pageSetup;
    if (block.kind === "paragraph") visit(block.runs);
    if (block.kind === "table")
      block.rows.forEach((row) => {
        for (const cell of row) for (const p of cell.paragraphs) visit(p.runs);
      });
  }
  if (parts.endnotes) parts.endnotes = [...end.used.values()];
}
