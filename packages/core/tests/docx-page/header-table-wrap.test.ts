import { describe, expect, it } from "vitest";
import { extractHeaderFooterEntry } from "../../src/adapters/docx/docx-header-footer.js";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parsedDocx } from "./parsed-docx.js";

const cell = (text: string) => `<w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
const table = (borders: string) =>
  `<w:tbl><w:tblPr>${borders}</w:tblPr><w:tblGrid><w:gridCol w:w="1500"/><w:gridCol w:w="1500"/></w:tblGrid><w:tr>${cell("a long header cell text that is wider than its column")}${cell("next")}</w:tr></w:tbl>`;

function page(borders: string) {
  const entry = extractHeaderFooterEntry(table(borders));
  const headers = { defaultText: entry.text, tabs: { default: entry.tabs ?? [] } };
  return layoutDocxDocument(parsedDocx(["body"], { headers })).pages[0];
}

describe("#2511 long text in a header table cell", () => {
  it("wraps inside its column, with or without borders", () => {
    for (const borders of [
      "",
      '<w:tblBorders><w:top w:val="single"/><w:insideV w:val="single"/></w:tblBorders>',
    ]) {
      const laid = page(borders);
      const lines = laid?.headerFooter ?? [];
      expect(lines.length).toBeGreaterThan(2);
      const runs = lines.flatMap((line) =>
        line.runs.map((run) => ({ ...run, right: run.x + run.width })),
      );
      // The column is 75pt, with 5.4pt kept beside the text on both sides (#3430).
      for (const run of runs.filter((r) => r.text !== "next"))
        expect(run.right).toBeLessThanOrEqual(69.6);
      expect(runs.find((r) => r.text === "next")?.x).toBeCloseTo(80.4);
      expect(
        runs
          .map((r) => r.text)
          .join(" ")
          .replaceAll(/\s+/g, " "),
      ).toContain("wider than its");
      const last = lines.at(-1);
      expect(laid?.lines[0]?.y).toBeGreaterThanOrEqual((last?.y ?? 0) + (last?.height ?? 0));
    }
  });
});
