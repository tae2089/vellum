import { expect, test } from "@playwright/test";
import { evidence, save } from "./edit-fixture";
import { reopenFlattened, widgetPdf } from "./pdf-widget";

test("AcroForm text MaxLen applies before saving and reopening #2442", async ({ page }, info) => {
  await page.goto("/");
  const picker = page.locator("#file-picker");
  await picker.setInputFiles(widgetPdf("/FT /Tx /T (Short) /MaxLen 4 /V (123)"));
  const input = page.locator('[data-field-name="Short"]');
  await expect(input).toHaveValue("123");
  await input.clear();
  await input.pressSequentially("12345678");
  await input.blur();
  await expect(input).toHaveValue("1234");
  await input.fill("87654321");
  await input.blur();
  await expect(input).toHaveValue("8765");
  const path = await save(page, info, "saved.pdf");
  await page.reload();
  await picker.setInputFiles(path);
  await expect(input).toHaveValue("8765");
  await expect(input).toHaveAttribute("maxlength", "4");
  await evidence(page, 2442);
  await expect(await reopenFlattened(page)).toContainText("8765");
});
