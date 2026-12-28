import { expect, test } from "@playwright/test";
import { button } from "../edit-fixture";
import { captureSlide } from "../pptx-table-fixture";
import { roundedChartDocx } from "./rounded-chart-docx";

test("#3561 DOCX PDF export preserves the rounded chart border when reopened", async ({
  page,
}, info) => {
  await page.goto("/");
  const picker = page.locator("#file-picker");
  await picker.setInputFiles({ name: "rounded.docx", mimeType: "", buffer: roundedChartDocx() });
  await expect(button(page, "Page 1")).toBeVisible();
  const pdf = Buffer.from(
    await page
      .locator("vellum-viewer")
      .first()
      .evaluate(async (el) =>
        Array.from(
          await (
            el as HTMLElement & { saveDocument(options: { format: "pdf" }): Promise<Uint8Array> }
          ).saveDocument({ format: "pdf" }),
        ),
      ),
  );
  await picker.setInputFiles({ name: "rounded.pdf", mimeType: "application/pdf", buffer: pdf });
  await expect(button(page, "Page 1")).toBeVisible();
  await expect(page.locator(".viewport canvas").first()).toBeVisible();
  await expect(button(page, "Save PDF")).toBeEnabled();
  const border = pdf.toString().match(/0\.573 0\.133 0\.294 RG 3\.00 w [^\r\n]+/)?.[0] ?? "";
  expect(border.match(/ c\b/g) ?? []).toHaveLength(4);
  await captureSlide(page, info, 3561);
});
