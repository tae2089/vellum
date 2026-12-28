import { describe, expect, it } from "vitest";
import { prepareParagraphXml } from "../../src/adapters/docx/docx-page/paragraph-xml.js";

describe("#2596 text boxes that hold links", () => {
  it("keeps the box whole by unwrapping the links inside it", () => {
    const xml =
      '<w:p><w:hyperlink r:id="a"><w:r><w:t>out</w:t></w:r></w:hyperlink><w:txbxContent><w:p><w:hyperlink r:id="b"><w:r><w:t>in</w:t></w:r></w:hyperlink></w:p></w:txbxContent></w:p>';
    const out = prepareParagraphXml(xml);
    expect(out).toContain('<w:hyperlink r:id="a">');
    expect(out).toContain("<w:txbxContent><w:p><w:r><w:t>in</w:t></w:r></w:p></w:txbxContent>");
  });
});
