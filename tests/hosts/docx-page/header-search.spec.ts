import { expect, test } from "@playwright/test";
import { buildStoredZip } from "../../../packages/core/src/adapters/docx/docx-serializer.js";
import { captureTable } from "../docx-table-fixture";
import { button } from "../edit-fixture";

const W =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const part = (tag: string, text: string, linked: string) =>
  `<w:${tag} ${W}><w:p>${run(text)}<w:hyperlink r:id="rl">${run(linked)}</w:hyperlink></w:p></w:${tag}>`;
const rels = (entries: string) => `<Relationships>${entries}</Relationships>`;
const link = rels(
  '<Relationship Id="rl" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/part" TargetMode="External"/>',
);

test("#2590 DOCX header and footer text is searchable and linked", async ({ page: p }, info) => {
  const files = {
    "word/document.xml": `<w:document ${W}><w:body><w:p>${run("Body")}</w:p><w:sectPr><w:headerReference w:type="default" r:id="rh"/><w:footerReference w:type="default" r:id="rf"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": rels(
      '<Relationship Id="rh" Target="header1.xml" Type="header"/><Relationship Id="rf" Target="footer1.xml" Type="footer"/>',
    ),
    "word/header1.xml": part("hdr", "Upper ", "headerlink"),
    "word/footer1.xml": part("ftr", "Lower ", "footerlink"),
    "word/_rels/header1.xml.rels": link,
    "word/_rels/footer1.xml.rels": link,
  };
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles({
    name: "header-search.docx",
    mimeType: "application/octet-stream",
    buffer: Buffer.from(
      buildStoredZip(
        Object.entries(files).map(([name, data]) => ({
          name,
          data: new TextEncoder().encode(data),
        })),
      ),
    ),
  });
  const page = p.locator('.page-slot[data-page="0"]');
  await expect(page.locator(".text-layer")).toContainText("Upper headerlink");
  await expect(page.locator(".text-layer")).toContainText("Lower footerlink");
  await expect(page.locator('a[href="https://example.com/part"]')).toHaveCount(2);
  await button(p, "Search").click();
  await p.locator(".search-input").fill("footerlink");
  await p.keyboard.press("Enter");
  await expect(page.locator(".search-hit").first()).toBeVisible();
  await captureTable(p, info, 2590);
});
