import { describe, expect, it } from "vitest";
import { extractHeaderFooterEntry } from "../../src/adapters/docx/docx-header-footer.js";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parsedDocx } from "./parsed-docx.js";

const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const cell = (text: string) => `<w:tc><w:p>${run(text)}</w:p></w:tc>`;
const table = (...cells: string[]) =>
  `<w:tbl><w:tblGrid>${cells.map(() => '<w:gridCol w:w="2000"/>').join("")}</w:tblGrid><w:tr>${cells.join("")}</w:tr></w:tbl>`;

function page(xml: string) {
  const entry = extractHeaderFooterEntry(xml);
  const headers = { defaultText: entry.text, tabs: { default: entry.tabs ?? [] } };
  const [laid] = layoutDocxDocument(parsedDocx(["body"], { headers })).pages;
  if (!laid) throw new Error("no page");
  for (const span of laid.spans)
    expect(laid.fullText.slice(span.charStart, span.charEnd)).toBe(span.text);
  return laid;
}

describe("#2511 header tab groups and cells in the search text", () => {
  it("separates them in the text without moving what is drawn", () => {
    const cells = page(table(cell("left"), cell("right")));
    expect(cells.fullText).toBe("body\nleft\tright");
    expect(cells.headerFooter?.[0]?.runs.map((r) => r.text)).toEqual(["left", "right"]);
    const tabbed = page(`<w:p>${run("one")}<w:r><w:tab/></w:r>${run("two")}</w:p>`);
    expect(tabbed.fullText).toBe("body\none\ttwo");
    expect(page(table(cell(""), cell("only"))).fullText).toBe("body\nonly");
  });
});
