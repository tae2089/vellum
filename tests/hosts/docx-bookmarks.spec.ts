import { expect, test } from "@playwright/test";
import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";
import { button } from "./edit-fixture";

function book() {
  const field = (instruction: string, label: string) =>
    `<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${instruction}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>${label}</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>`;
  const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:hyperlink w:anchor="책갈피"><w:r><w:t>Anchor</w:t></w:r></w:hyperlink></w:p>
${field(' HYPERLINK \\l "책갈피" ', "Jump")}
${field(" REF 책갈피 \\h ", "Reference")}
${field(" PAGEREF 책갈피 \\h ", "Page")}
<w:p><w:fldSimple w:instr="REF 책갈피 \\h"><w:r><w:t>Simple</w:t></w:r></w:fldSimple></w:p>
${field(" REF 책갈피 ", "Plain")}
<w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:r><w:t>Second</w:t></w:r></w:p>
<w:p><w:pPr><w:spacing w:before="10800"/></w:pPr><w:bookmarkStart w:id="1" w:name="책갈피"/><w:r><w:t>Destination</w:t></w:r><w:bookmarkEnd w:id="1"/></w:p>
</w:body></w:document>`;
  return {
    name: "links.docx",
    mimeType: "application/octet-stream",
    buffer: Buffer.from(
      buildStoredZip([{ name: "word/document.xml", data: new TextEncoder().encode(xml) }]),
    ),
  };
}
test("DOCX bookmark and clickable reference fields reveal the actual destination #2408", async ({
  page: p,
}, info) => {
  await p.setViewportSize({ width: 1080, height: 605 });
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles(book());
  const links = p.locator("button.pdf-link");
  await expect(links).toHaveCount(5);
  for (let i = 0; i < 5; i++) {
    await links.nth(i).click();
    await expect(p.locator(".page-input")).toHaveValue("2");
    await expect(p.locator(".text-layer").getByText("Destination", { exact: true })).toBeInViewport(
      { ratio: 0.9 },
    );
    if (i < 4) {
      await button(p, "Page 1").click();
      await expect(links.first()).toBeInViewport();
    }
  }
  if (process.env.VELLUM_EVIDENCE && ["wc", "wc-chromium"].includes(info.project.name))
    await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2408.png` });
});
