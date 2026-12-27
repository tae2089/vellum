import { expect, test } from "@playwright/test";
import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";

function notes() {
  const files = {
    "word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
 <w:p><w:r><w:t>First</w:t><w:footnoteReference w:id="5"/></w:r></w:p>
 <w:p><w:r><w:t>Second</w:t><w:footnoteReference w:id="2"/></w:r></w:p>
 <w:p><w:r><w:t>Custom</w:t><w:footnoteReference w:id="8" w:customMarkFollows="1"/><w:t>*</w:t></w:r></w:p>
 <w:sectPr><w:pgSz w:w="12000" w:h="8600"/><w:footnotePr><w:numFmt w:val="upperRoman"/></w:footnotePr></w:sectPr>
 </w:body></w:document>`,
    "word/footnotes.xml": `<w:footnotes>
 <w:footnote w:id="5"><w:p><w:r><w:t>Regular</w:t></w:r></w:p></w:footnote>
 <w:footnote w:id="2"><w:p><w:r><w:rPr><w:b/><w:color w:val="FF0000"/></w:rPr><w:t>Strong</w:t></w:r></w:p></w:footnote>
 <w:footnote w:id="8"><w:p><w:r><w:t>Custom note</w:t></w:r></w:p></w:footnote>
 </w:footnotes>`,
    "word/endnotes.xml":
      '<w:endnotes><w:endnote w:id="3"><w:p><w:r><w:t>Orphan</w:t></w:r></w:p></w:endnote></w:endnotes>',
  };
  return {
    name: "notes.docx",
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
test("DOCX note labels, styled runs, custom marks and orphan endnotes #2434", async ({
  page: p,
}, info) => {
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles(notes());
  const first = p.locator('.page-slot[data-page="0"] .text-layer');
  await expect(first).toContainText("First[I]Second[II]Custom*");
  await expect(first).toContainText("[I] Regular[II] Strong* Custom note");
  await expect(p.locator(".page-slot")).toHaveCount(1);
  await expect
    .poll(() =>
      p
        .locator(".page-slot canvas")
        .first()
        .evaluate((canvas: HTMLCanvasElement) => {
          const data = canvas
            .getContext("2d")
            ?.getImageData(0, 0, canvas.width, canvas.height).data;
          if (!data) return 0;
          let red = 0;
          for (let i = 0; i < data.length; i += 4)
            if (data[i] > 180 && data[i + 1] < 100 && data[i + 2] < 100) red++;
          return red;
        }),
    )
    .toBeGreaterThan(5);
  if (process.env.VELLUM_EVIDENCE && ["wc", "wc-chromium"].includes(info.project.name))
    await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2434.png` });
});
