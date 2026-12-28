import { expect, test } from "@playwright/test";
import { openFloats } from "../docx-page/float-fixture";

test("DOCX footnote and endnote links navigate to a body bookmark #3417", async ({ page }) => {
  const body =
    '<w:p><w:bookmarkStart w:id="1" w:name="start"/><w:r><w:t>Start</w:t><w:footnoteReference w:id="1"/><w:endnoteReference w:id="1"/></w:r><w:bookmarkEnd w:id="1"/></w:p><w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:bookmarkStart w:id="2" w:name="next"/><w:r><w:t>Destination</w:t></w:r><w:bookmarkEnd w:id="2"/></w:p>';
  const note = (kind: string, to: string) =>
    `<w:${kind}s><w:${kind} w:id="1"><w:p><w:hyperlink w:anchor="${to}"><w:r><w:t>Jump to bookmark</w:t></w:r></w:hyperlink></w:p></w:${kind}></w:${kind}s>`;
  await openFloats(page, body, {
    "word/footnotes.xml": note("footnote", "next"),
    "word/endnotes.xml": note("endnote", "start"),
  });
  const forward = page.locator('button.pdf-link[data-dest-page="1"]');
  await expect(forward).toHaveCount(1);
  await forward.click();
  await expect(
    page.locator('.page-slot[data-page="1"] .text-layer').getByText("Destination"),
  ).toBeInViewport();
  await expect(page.locator('button.pdf-link[data-dest-page="0"]')).toHaveCount(1);
});
