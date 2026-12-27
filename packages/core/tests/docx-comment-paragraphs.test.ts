import { expect, it } from "vitest";
import { parseComments } from "../src/adapters/docx/docx-xml.js";

it("preserves blank comment paragraphs without splitting adjacent runs #2436", () => {
  const xml = `<w:comments>
 <w:comment w:id="3"><w:p><w:r><w:t>A</w:t></w:r><w:r><w:t>B</w:t></w:r></w:p><w:p/><w:p><w:r><w:t>C</w:t></w:r></w:p></w:comment>
 <w:comment w:id="4"><w:r><w:t>D</w:t></w:r></w:comment>
 <w:comment w:id="5"><w:p/><w:p/></w:comment></w:comments>`;
  expect(parseComments(xml).map((c) => c.text)).toEqual(["AB\n\nC", "D"]);
});
