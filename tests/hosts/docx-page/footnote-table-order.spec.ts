import { expect, test } from "@playwright/test";
import { buildStoredZip } from "../../../packages/core/src/adapters/docx/docx-serializer.js";
import { captureTable, table } from "../docx-table-fixture";

const reference = (text: string, id: number) =>
  `<w:p><w:r><w:t>${text}</w:t><w:footnoteReference w:id="${id}"/></w:r></w:p>`;
const note = (id: number, text: string) =>
  `<w:footnote w:id="${id}"><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:footnote>`;

test("#2631 DOCX table footnote listed before a later body footnote", async ({ page: p }, info) => {
  const cell = `<w:tc>${reference("Cell", 2)}</w:tc>`;
  const files = {
    "word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${table(`<w:tr>${cell}</w:tr>`, "", [3000])}${reference("Body", 3)}</w:body></w:document>`,
    "word/footnotes.xml": `<w:footnotes>${note(3, "From body")}${note(2, "From table")}</w:footnotes>`,
  };
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles({
    name: "order.docx",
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
  const text = p.locator('.page-slot[data-page="0"] .text-layer');
  await expect(text).toContainText("[1] From table[2] From body");
  await captureTable(p, info, 2631);
});
