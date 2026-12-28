import { formatNumValue } from "./docx-numbering-fmt.js";
import type { NoteSetup } from "./docx-page/note-settings.js";
import type { DocxBlock, DocxFootnote, DocxPageSetup, DocxRun, DocxTable } from "./docx-types.js";

function createLabeler(notes: DocxFootnote[]) {
  const byId = new Map(notes.map((note) => [note.id, note]));
  const used = new Map<string, DocxFootnote>();
  let sequence = 0;
  return {
    used,
    /** A section starts its own count; `start` moves the first number (#2611). */
    section(start = 1, restart = false, first = false) {
      if (first || restart) sequence = start - 1;
    },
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

/** Note runs keep the relationship ID until their part's targets are known (#2591). */
function resolveNoteLinks(notes: DocxFootnote[] = [], targets: Record<string, string> = {}) {
  for (const run of notes.flatMap((note) => note.runs ?? [])) {
    const { linkId } = run as DocxRun & { linkId?: string };
    // A bookmark of this document needs no relationship (#3417).
    const target = linkId?.startsWith("#") ? linkId : targets[linkId ?? ""];
    if (target) run.hyperlink = target;
  }
}

/** Resolve labels before measuring runs, building text spans or indexing text. */
export function labelDocxNotes(
  blocks: DocxBlock[],
  setup: DocxPageSetup,
  parts: { footnotes?: DocxFootnote[]; endnotes?: DocxFootnote[] },
): void {
  if (!parts.footnotes && !parts.endnotes) return;
  resolveNoteLinks(parts.footnotes, (setup as NoteSetup).footnoteLinks);
  resolveNoteLinks(parts.endnotes, (setup as NoteSetup).endnoteLinks);
  const foot = createLabeler(parts.footnotes ?? []);
  const end = createLabeler(parts.endnotes ?? []);
  let section = setup;
  const enter = (next: NoteSetup, first = false) => {
    foot.section(next.footnoteStart, next.footnoteRestart, first);
    end.section(next.endnoteStart, false, first);
  };
  enter(setup, true);
  function visit(runs: DocxRun[]) {
    for (const [i, run] of runs.entries()) {
      if (run.footnoteRefId)
        foot.apply(run.footnoteRefId, run, runs[i + 1], section.footnoteFormat);
      if (run.endnoteRefId) end.apply(run.endnoteRefId, run, runs[i + 1], section.endnoteFormat);
    }
  }
  // A nested table sits before the cell paragraph at its `before` index.
  function visitTable(table: DocxTable) {
    for (const cell of table.rows.flat()) {
      const nested = cell.nestedTables ?? [];
      for (let i = 0; i <= cell.paragraphs.length; i++) {
        for (const entry of nested) if (entry.before === i) visitTable(entry.table);
        visit(cell.paragraphs[i]?.runs ?? []);
      }
    }
  }
  for (const block of blocks) {
    if (block.kind === "sectionBreak") {
      section = block.pageSetup;
      enter(section);
    }
    if (block.kind === "paragraph") visit(block.runs);
    if (block.kind === "table") visitTable(block);
  }
  // Note lists follow reference order; unreferenced footnotes stay after them (#2631).
  if (parts.footnotes) {
    const used = new Set(foot.used.values());
    parts.footnotes = [...used, ...parts.footnotes.filter((note) => !used.has(note))];
  }
  if (parts.endnotes) parts.endnotes = [...end.used.values()];
}
