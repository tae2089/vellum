import { expect, test } from "@playwright/test";
import { button, form } from "./edit-fixture";

for (const file of [
  "rich-korean-sample.docx",
  "korean-sample.xlsx",
  "korean-sample.pptx",
  "korean-sample.hwp",
]) {
  test(`Security does not offer encrypted PDF export for ${file} #2381`, async ({
    page: p,
  }, info) => {
    await p.goto("/");
    const picker = p.locator("#file-picker");
    await picker.setInputFiles(`tests/fixtures/${file}`);
    await expect(button(p, "Page 1")).toBeVisible();
    await button(p, "Tools").click();
    await p.getByRole("tab", { name: "Security" }).click();
    const notice = p.locator('[data-unavailable-tool="encryption"]');
    await expect(notice).toHaveText("Encrypted saving is available only for PDF documents.");
    await expect(p.locator("vellum-encryption-dialog")).toHaveCount(0);
    await expect(p.getByText("Encrypted PDF saved.")).toHaveCount(0);
    if (file.endsWith(".docx")) {
      if (process.env.VELLUM_EVIDENCE && info.project.name === "wc") {
        await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2381.png` });
      }
      await picker.setInputFiles(form);
      await expect(p.locator('[data-field-name="applicant_name"]')).toBeVisible();
      await expect(button(p, "Encrypt & Save")).toBeVisible();
      await expect(notice).toHaveCount(0);
    }
  });
}
