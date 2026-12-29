import { expect, test } from "@playwright/test";
import { openMore, openTool } from "../more-menu";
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
    await openMore(p);
    await expect(p.locator('[data-action="tool-diff"]')).toBeVisible();
    await expect(p.locator('[data-action="tool-security"]')).toHaveCount(0);
    await p.keyboard.press("Escape");
    await expect(p.locator("vellum-encryption-dialog")).toHaveCount(0);
    await expect(p.getByText("Encrypted PDF saved.")).toHaveCount(0);
    if (file.endsWith(".docx")) {
      if (process.env.VELLUM_EVIDENCE && info.project.name === "wc") {
        await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2381.png` });
      }
      await picker.setInputFiles(form);
      await expect(p.locator('[data-field-name="applicant_name"]')).toBeVisible();
      await openTool(p, "security");
      await expect(button(p, "Encrypt & Save")).toBeVisible();
    }
  });
}
