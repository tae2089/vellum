import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { extractShapeFromRun } from "../../src/adapters/docx/docx-notes.js";
import { prepareParagraphXml } from "../../src/adapters/docx/docx-page/paragraph-xml.js";
import type { DocxRelationship } from "../../src/adapters/docx/docx-types.js";
import { parsedDocx } from "./parsed-docx.js";

const rels = new Map(
  [
    ["web", "https://example.com/"],
    ["bad", "javascript:alert(1)"],
  ].map(([id, target]) => [id, { id, target, type: "" } as DocxRelationship]),
);

function box(id: string) {
  const inner = id
    ? `<w:hyperlink r:id="${id}"><w:r><w:t>press</w:t></w:r></w:hyperlink>`
    : "<w:r><w:t>press</w:t></w:r>";
  const xml = prepareParagraphXml(
    `<w:p><w:r><wp:extent cx="1270000" cy="635000"/><wps:wsp><wps:txbx><w:txbxContent><w:p>${inner}</w:p></w:txbxContent></wps:txbx></wps:wsp></w:r></w:p>`,
  );
  const block = extractShapeFromRun(xml, rels);
  return layoutDocxDocument(parsedDocx([""], { blocks: [block as never] })).pages[0];
}

describe("#3425 link inside a text box", () => {
  it("can be pressed", () => {
    const page = box("web");
    expect(page?.links.map((link) => link.uri)).toEqual(["https://example.com/"]);
    expect(page?.fullText).toContain("press");
  });

  // Text without a link, and unsafe targets, stay plain text.
  it("adds no link otherwise", () => {
    for (const id of ["", "bad", "missing"]) expect(box(id)?.links).toEqual([]);
  });
});
