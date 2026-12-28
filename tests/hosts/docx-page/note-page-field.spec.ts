import { expect, test } from "@playwright/test";
import { openFloats } from "./float-fixture";

test("#3416 DOCX page field inside a footnote", async ({ page: p }) => {
  const fld = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
  const page = `${fld("begin")}<w:r><w:instrText> PAGE </w:instrText></w:r>${fld("end")}`;
  const note = `<w:footnotes><w:footnote w:id="1"><w:p><w:r><w:t>NOTE</w:t></w:r>${page}<w:r><w:t>END</w:t></w:r></w:p></w:footnote></w:footnotes>`;
  await openFloats(
    p,
    '<w:p><w:r><w:t>one</w:t></w:r></w:p><w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:r><w:t>two</w:t></w:r><w:r><w:footnoteReference w:id="1"/></w:r></w:p>',
    { "word/footnotes.xml": note },
  );
  await p.getByRole("button", { name: "Page 2", exact: true }).click();
  await expect(p.locator(`.page-slot[data-page="1"] .text-layer`)).toContainText("NOTE2END");
});
