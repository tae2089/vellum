import { describe, expect, it } from "vitest";
import {
  extractHeaderFooterEntry,
  resolveHeaderFooterForPage,
} from "../../src/adapters/docx/docx-header-footer.js";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parsedDocx } from "./parsed-docx.js";

const p = (text: string) => (text ? `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>` : "<w:p/>");
const cell = (...paragraphs: string[]) => `<w:tc>${paragraphs.map(p).join("")}</w:tc>`;
const table = (...cells: string[]) =>
  `<w:tbl><w:tblGrid>${cells.map(() => '<w:gridCol w:w="2000"/>').join("")}</w:tblGrid><w:tr>${cells.join("")}</w:tr></w:tbl>`;

function lay(xml: string) {
  const entry = extractHeaderFooterEntry(xml);
  const headers = { defaultText: entry.text, tabs: { default: entry.tabs ?? [] } };
  const [page] = layoutDocxDocument(parsedDocx(["body"], { headers })).pages;
  const lines = (page?.headerFooter ?? []).map((line) =>
    line.runs.map((run) => `${run.text}@${run.x}`).join(" "),
  );
  return { entry, page, lines };
}

describe("#2511 paragraphs inside a header table cell", () => {
  it("puts each paragraph on its own line, empty ones included", () => {
    const { lines, page, entry } = lay(table(cell("first", "", "third", "fourth"), cell("only")));
    // A table cell keeps Word's default 5.4pt beside its text (#3430).
    expect(lines).toEqual(["first@5.4 only@105.4", "", "third@5.4", "fourth@5.4"]);
    expect(page?.fullText).not.toContain("firstthird");
    expect(page?.fullText).not.toContain("thirdfourth");
    expect(resolveHeaderFooterForPage({ defaultText: entry.text }, "", 1, 1)).not.toMatch(
      /[\uE000-\uF8FF]|firstthird/,
    );
  });

  it("wraps a long paragraph and still starts the next one on a new line", () => {
    const { lines } = lay(table(cell("a long first paragraph that wraps in the cell", "next")));
    expect(lines.length).toBeGreaterThan(2);
    expect(lines.at(-1)).toBe("next@5.4");
  });
});
