import { describe, expect, it } from "vitest";
import { extractHeaderFooterEntry } from "../../src/adapters/docx/docx-header-footer.js";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parsedDocx } from "./parsed-docx.js";

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const rels = new Map([["rl", { id: "rl", target: "https://example.com/h", type: "hyperlink" }]]);
const header = extractHeaderFooterEntry(
  `<w:p>${run("Head ")}<w:hyperlink r:id="rl">${run("linked")}</w:hyperlink></w:p>`,
  "",
  rels,
);

describe("#2590 header and footer text", () => {
  it("joins the page text, its spans and links on every page", () => {
    const doc = parsedDocx(["Body", "Next"], {
      headerText: header.text,
      footerText: "Foot \uE000PAGE\uE001/\uE000NUMPAGES\uE001",
    });
    const second = doc.blocks[1];
    if (second?.kind === "paragraph") second.pageBreakBefore = true;
    const { pages } = layoutDocxDocument(doc);
    for (const [i, page] of pages.entries()) {
      expect(page.fullText).toContain(`Head linked\nFoot ${i + 1}/2`);
      for (const span of page.spans)
        expect(page.fullText.slice(span.charStart, span.charEnd)).toBe(span.text);
      expect(page.links.map((link) => link.uri)).toEqual(["https://example.com/h"]);
    }
    expect(new Set(pages.flatMap((page) => page.links.map((link) => link.id))).size).toBe(2);
  });

  it("drops unsafe link targets", () => {
    const entry = extractHeaderFooterEntry(
      `<w:p><w:hyperlink r:id="rl">${run("bad")}</w:hyperlink></w:p>`,
      "",
      new Map([["rl", { id: "rl", target: "javascript:alert(1)", type: "hyperlink" }]]),
    );
    const { pages } = layoutDocxDocument(parsedDocx(["Body"], { headerText: entry.text }));
    expect(pages[0]?.fullText).toContain("bad");
    expect(pages[0]?.links).toEqual([]);
  });
});
