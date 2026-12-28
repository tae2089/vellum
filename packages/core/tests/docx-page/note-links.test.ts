import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { labelDocxNotes } from "../../src/adapters/docx/docx-note-labels.js";
import { parseFootnotesXml } from "../../src/adapters/docx/docx-notes.js";
import { DEFAULT_PAGE_SETUP } from "../../src/adapters/docx/docx-types.js";
import { parsedDocx } from "./parsed-docx.js";

const xml =
  '<w:footnotes><w:footnote w:id="1"><w:p><w:r><w:t>see </w:t></w:r><w:hyperlink r:id="rl"><w:r><w:t>there</w:t></w:r></w:hyperlink></w:p></w:footnote></w:footnotes>';

describe("#2591 links in footnotes", () => {
  it("resolves the link through the note relationships", () => {
    const footnotes = parseFootnotesXml(xml, "w:footnote");
    const setup = { ...DEFAULT_PAGE_SETUP, footnoteLinks: { rl: "https://example.com/n" } };
    labelDocxNotes([], setup, { footnotes });
    const [page] = layoutDocxDocument(parsedDocx(["body"], { footnotes })).pages;
    expect(page?.links.map((link) => link.uri)).toEqual(["https://example.com/n"]);
    expect(page?.fullText).toContain("see there");
  });
});
