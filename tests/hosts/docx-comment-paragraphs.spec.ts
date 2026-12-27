import { expect, test } from "@playwright/test";
import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";
import { comments } from "./edit-fixture";

test("preserves paragraph boundaries in DOCX review comments #2436", async ({ page: p }, info) => {
  const files = {
    "word/document.xml":
      "<w:document><w:body><w:p><w:r><w:t>Body</w:t></w:r></w:p></w:body></w:document>",
    "word/comments.xml": `<w:comments><w:comment w:id="0" w:author="Author">
      <w:p><w:r><w:t>메모</w:t></w:r><w:r><w:t xml:space="preserve"> 내용 0</w:t></w:r></w:p>
      <w:p><w:r><w:t>둘째 문단</w:t></w:r></w:p>
      </w:comment></w:comments>`,
  };
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles({
    name: "comments.docx",
    mimeType: "application/octet-stream",
    buffer: Buffer.from(
      buildStoredZip(
        Object.entries(files).map(([name, text]) => ({
          name,
          data: new TextEncoder().encode(text),
        })),
      ),
    ),
  });
  await expect(p.locator(".text-layer")).toContainText("Body");
  await comments(p);
  const preview = p.locator(".review-preview");
  await expect(preview).toBeVisible();
  expect(await preview.textContent()).toBe("메모 내용 0\n둘째 문단");
  expect(await preview.innerText()).toBe("메모 내용 0\n둘째 문단");
  if (process.env.VELLUM_EVIDENCE && ["wc", "wc-chromium"].includes(info.project.name))
    await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2436.png` });
});
