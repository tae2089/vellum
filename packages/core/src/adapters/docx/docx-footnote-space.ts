import type { LayoutLine } from "./docx-layout-types.js";
import { measureFootnote } from "./docx-notes-layout.js";
import type { DocxFootnote } from "./docx-types.js";

/** Keep room for the footnotes referenced by lines already accepted on this page. */
export class FootnoteSpace {
  private readonly notes: Map<string, DocxFootnote>;
  private readonly seen = new Set<string>();
  reserved = 0;
  constructor(notes: DocxFootnote[]) {
    this.notes = new Map(notes.map((note) => [note.id, note]));
  }
  reset(): void {
    this.seen.clear();
    this.reserved = 0;
  }
  fitLine(
    st: { y: number; bottomLimit: number; marginTop: number; contentWidth: number },
    line: LayoutLine,
    advance: () => void,
  ): void {
    if (!this.notes.size) {
      if (st.y + line.height > st.bottomLimit && st.y > st.marginTop) advance();
      return;
    }
    let added = this.measure(line, st.contentWidth);
    if (st.y + line.height + added.height > st.bottomLimit && st.y > st.marginTop) {
      advance();
      added = this.measure(line, st.contentWidth);
    }
    for (const id of added.ids) this.seen.add(id);
    // Very long notes still spill to continuation pages.
    const fit = Math.max(0, Math.min(added.height, st.bottomLimit - st.y - line.height));
    this.reserved += fit;
    st.bottomLimit -= fit;
  }
  private measure(line: LayoutLine, width: number) {
    const ids = new Set<string>();
    let height = 0;
    for (const run of line.runs) {
      const id = run.footnoteRefId;
      if (!id || this.seen.has(id) || ids.has(id)) continue;
      const note = this.notes.get(id);
      if (!note) continue;
      height += measureFootnote(note, width, !this.seen.size && !ids.size);
      ids.add(id);
    }

    return { ids, height };
  }
}
