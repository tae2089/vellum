import { expect, test } from "@playwright/test";
import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";

const levels = [0, 1, 2, 0, 1, 2];
function numbered() {
  const files = {
    "word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Control</w:t></w:r></w:p>
 ${levels.map((l, i) => `<w:p><w:pPr><w:numPr><w:ilvl w:val="${l}"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Item${i}</w:t></w:r></w:p>`).join("")}</w:body></w:document>`,
    "word/numbering.xml": `<w:numbering><w:abstractNum w:abstractNumId="0">
 <w:lvl w:ilvl="0"><w:numFmt w:val="upperRoman"/><w:lvlText w:val="%1"/><w:suff w:val="nothing"/></w:lvl>
 <w:lvl w:ilvl="1"><w:lvlText w:val="%1.%2"/><w:lvlRestart w:val="0"/></w:lvl>
 <w:lvl w:ilvl="2"><w:lvlText w:val="%1.%2.%3"/><w:isLgl/></w:lvl>
 </w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`,
  };
  return {
    name: "levels.docx",
    mimeType: "application/octet-stream",
    buffer: Buffer.from(
      buildStoredZip(
        Object.entries(files).map(([name, body]) => ({
          name,
          data: new TextEncoder().encode(body),
        })),
      ),
    ),
  };
}
test("DOCX numbering keeps suffix-free labels tight at different zooms #2422", async ({
  page: p,
}, info) => {
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles(numbered());
  const spans = p.locator(".page-slot .text-layer span");
  await expect(spans).toHaveCount(7);
  for (const scale of [1, 1.2]) {
    if (scale > 1) await p.getByRole("button", { name: "Zoom in", exact: true }).click();
    await expect
      .poll(() =>
        spans.evaluateAll(
          (spans) => spans[1].getBoundingClientRect().x - spans[0].getBoundingClientRect().x,
        ),
      )
      .toBeLessThan(10 * scale);
  }
  await expect(p.locator(".page-slot canvas").first()).toBeVisible();
  if (process.env.VELLUM_EVIDENCE && ["wc", "wc-chromium"].includes(info.project.name))
    await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2422.png` });
});
