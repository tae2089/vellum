import { expect, it } from "vitest";
import { layoutDocxDocument } from "../src/adapters/docx/docx-layout.js";
import { parseDocxArchive } from "../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../src/adapters/docx/docx-serializer.js";

it("resolves body-level and inline bookmarks after final layout and leaves missing anchors unresolved", async () => {
  const body = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
 <w:bookmarkStart w:id="1" w:name="First"/>
 <w:p><w:r><w:t>Start</w:t></w:r><w:bookmarkEnd w:id="1"/>
 <w:bookmarkStart w:id="2" w:name="Second"/><w:r><w:t>Next</w:t></w:r></w:p>
 <w:p><w:pPr><w:pageBreakBefore/></w:pPr>
 <w:hyperlink w:anchor="First"><w:r><w:t>Back</w:t></w:r></w:hyperlink>
 <w:fldSimple w:instr="REF &quot;Second&quot; \\h"><w:r><w:t>Also</w:t></w:r></w:fldSimple>
 <w:hyperlink w:anchor="Missing"><w:r><w:t>Missing</w:t></w:r></w:hyperlink></w:p>
 </w:body></w:document>`;
  const parsed = await parseDocxArchive(
    buildStoredZip([{ name: "word/document.xml", data: new TextEncoder().encode(body) }]),
    "bookmarks.docx",
  );
  const { pages } = layoutDocxDocument(parsed);
  expect(pages[1]?.links).toMatchObject([
    { uri: null, destPageIndex: 0, destRect: pages[0].spans[0].rect },
    { uri: null, destPageIndex: 0, destRect: pages[0].spans[1].rect },
    { uri: "#Missing", destPageIndex: null },
  ]);
});
