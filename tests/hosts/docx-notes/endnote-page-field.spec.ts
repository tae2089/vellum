import { expect, test } from "@playwright/test";
import { openFloats } from "../docx-page/float-fixture";

test("#3545 DOCX page field of an endnote that spills reads its own page", async ({ page: p }) => {
  const fld = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
  const field = `${fld("begin")}<w:r><w:instrText> PAGE </w:instrText></w:r>${fld("end")}`;
  const notes = Array.from(
    { length: 120 },
    (_, i) =>
      `<w:endnote w:id="${i + 1}"><w:p><w:r><w:t xml:space="preserve">on page </w:t></w:r>${field}</w:p></w:endnote>`,
  ).join("");
  const refs = Array.from(
    { length: 120 },
    (_, i) => `<w:r><w:endnoteReference w:id="${i + 1}"/></w:r>`,
  ).join("");
  const size =
    '<w:sectPr><w:pgSz w:w="7000" w:h="5000"/><w:pgMar w:top="500" w:bottom="500" w:left="700" w:right="700"/></w:sectPr>';
  await openFloats(p, `<w:p><w:r><w:t>body</w:t></w:r>${refs}</w:p>${size}`, {
    "word/endnotes.xml": `<w:endnotes>${notes}</w:endnotes>`,
  });
  await p.getByRole("button", { name: "Page 2", exact: true }).click();
  await expect(p.locator('.page-slot[data-page="1"] .text-layer')).toContainText("on page 2");
});
