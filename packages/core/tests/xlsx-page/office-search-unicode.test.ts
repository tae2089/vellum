import { expect, test } from "vitest";
import { searchOfficePages } from "../../src/adapters/office-search.js";
import { registerSearchRects } from "../../src/adapters/office-search-widths.js";

const sample = "x 한글 café end";

function fixture() {
  let cursor = 0;
  const offsets: [line: number, start: number, end: number][] = [];
  const spans = [sample, sample.normalize("NFD")].map((text, line) => {
    const charStart = cursor;
    cursor += text.length + 1;
    const rect = { left: 0, top: line / 10, width: 0.5, height: 0.05 };
    registerSearchRects(rect, (start, end) => {
      offsets.push([line, start, end]);
      return [rect];
    });
    return { text, charStart, charEnd: cursor - 1, rect };
  });
  const pages = [{ spans, fullText: spans.map(({ text }) => text).join("\n") }];
  return {
    offsets,
    search(query: string, regex = false) {
      offsets.length = 0;
      return searchOfficePages(
        query,
        { regex, wholeWord: true },
        () => pages,
        (page) => page,
      );
    },
  };
}

test("Office canonical equivalence retains original UTF-16 ranges for highlights #2889", async () => {
  const { offsets, search } = fixture();
  for (const word of ["한글", "café", "end"]) {
    const expected = [sample, sample.normalize("NFD")].map((text, i) => {
      const needle = i === 0 ? word : word.normalize("NFD");
      const start = text.indexOf(needle);
      return [i, start, start + needle.length];
    });
    for (const query of [word, word.normalize("NFD")]) {
      expect((await search(query)).matches).toHaveLength(2);
      expect(offsets).toEqual(expected);
    }
  }
  expect((await search("café", true)).matches).toHaveLength(1);
});
