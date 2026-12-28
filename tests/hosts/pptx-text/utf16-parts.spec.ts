import { expect, test } from "@playwright/test";
import { buildStoredZip } from "../../../packages/core/src/adapters/docx/docx-serializer.js";
import { button } from "../edit-fixture";
import { captureSlide } from "../pptx-table-fixture";

test("DOCX body in UTF-16 without a byte order mark is shown and found #3402", async ({
  page: p,
}, info) => {
  const xml =
    '<?xml version="1.0" encoding="UTF-16LE"?><w:document><w:body><w:p><w:r><w:t>분기 검토 보고</w:t></w:r></w:p></w:body></w:document>';
  const buffer = Buffer.from(
    buildStoredZip([{ name: "word/document.xml", data: Buffer.from(xml, "utf16le") }]),
  );
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles({
    name: "utf16.docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    buffer,
  });
  await expect(button(p, "Page 1")).toBeVisible();
  await expect(p.locator(".text-layer span").first()).toContainText("분기 검토 보고");
  await captureSlide(p, info, 3402);
});
