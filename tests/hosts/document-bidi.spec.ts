import { expect, test } from "@playwright/test";
import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";

function docx(body: string) {
  const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>`;
  return {
    name: "document.docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    buffer: Buffer.from(
      buildStoredZip([{ name: "word/document.xml", data: new TextEncoder().encode(xml) }]),
    ),
  };
}

test("DOCX bidi paragraphs and bidiVisual tables start at the right #2412", async ({
  page: p,
}, info) => {
  await p.goto("/");
  const cell = (text: string) => `<w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
  const table = (enabled: string, first: string, second: string) =>
    `<w:tbl><w:tblPr><w:bidiVisual w:val="${enabled}"/></w:tblPr><w:tblGrid><w:gridCol w:w="3200"/><w:gridCol w:w="4800"/></w:tblGrid><w:tr>${cell(first)}${cell(second)}</w:tr></w:tbl>`;
  const body = `<w:p><w:pPr><w:bidi/></w:pPr><w:r><w:t>שלום</w:t></w:r><w:r><w:t>עולם</w:t></w:r></w:p>
 <w:p><w:pPr><w:bidi w:val="0"/></w:pPr><w:r><w:t>Left</w:t></w:r></w:p>
 ${table("1", "First", "Second")}${table("0", "Third", "Fourth")}`;
  await p.locator("#file-picker").setInputFiles(docx(body));
  const left = (text: string) =>
    p
      .getByText(text, { exact: true })
      .first()
      .evaluate((el) => el.getBoundingClientRect().left);
  await expect(p.locator(".text-layer")).toContainText("שלום");
  expect(await left("שלום")).toBeGreaterThan((await left("Left")) + 200);
  expect(await left("שלום")).toBeGreaterThan(await left("עולם"));
  expect(await left("First")).toBeGreaterThan(await left("Second"));
  expect(await left("Third")).toBeLessThan(await left("Fourth"));
  if (process.env.VELLUM_EVIDENCE && info.project.name === "wc-chromium")
    await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2412.png` });
});
