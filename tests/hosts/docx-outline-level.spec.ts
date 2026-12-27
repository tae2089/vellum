import { expect, test } from "@playwright/test";
import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";
import { evidence } from "./edit-fixture";

const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:r><w:t>First direct heading</w:t></w:r></w:p>
<w:p><w:pPr><w:pStyle w:val="Heading1"/><w:outlineLvl w:val="9"/></w:pPr><w:r><w:t>Body only</w:t></w:r></w:p>
<w:p><w:pPr><w:pageBreakBefore/><w:outlineLvl w:val="8"/></w:pPr><w:r><w:t>Deep heading</w:t></w:r></w:p>
</w:body></w:document>`;
test("DOCX direct outline levels override styles and navigate #2426", async ({ page: p }) => {
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles({
    name: "outline.docx",
    mimeType: "application/octet-stream",
    buffer: Buffer.from(
      buildStoredZip([{ name: "word/document.xml", data: new TextEncoder().encode(xml) }]),
    ),
  });
  await p.getByRole("tab", { name: "Outline", exact: true }).click();
  const entries = p.locator(".outline-btn");
  await expect(entries).toHaveText(["First direct heading", "Deep heading"]);
  await entries.last().click();
  await expect(p.locator(".page-input")).toHaveValue("2");
  await evidence(p, 2426);
  await entries.first().click();
  await expect(p.locator(".page-input")).toHaveValue("1");
});
