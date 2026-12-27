import { expect, test } from "vitest";
import { searchOfficePages } from "../../src/adapters/office-search.js";

const fullText = "공백 묶음\n공백\u00a0묶음\n공백\t묶음";
const spans = fullText.split("\n").map((text, i) => ({
  text,
  charStart: i * (text.length + 1),
  charEnd: i * (text.length + 1) + text.length,
  rect: { left: 0, top: i / 10, width: 0.3, height: 0.05 },
}));

function search(query: string, regex = false) {
  const pages = [{ fullText, spans }];
  return searchOfficePages(
    query,
    { regex, wholeWord: true },
    () => pages,
    (page) => page,
  );
}

test("Office literal spaces match non-breaking spaces at their original positions #2890", async () => {
  for (const query of ["공백 묶음", "공백\u00a0묶음"]) {
    expect((await search(query)).matches.map((m) => m.rects)).toEqual([
      [spans[0].rect],
      [spans[1].rect],
    ]);
  }
  expect((await search("공백 묶음", true)).matches.map((m) => m.rects)).toEqual([[spans[0].rect]]);
});
