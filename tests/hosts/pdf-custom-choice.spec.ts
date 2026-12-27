import { expect, test } from "@playwright/test";
import { evidence, save } from "./edit-fixture";
import { reopenFlattened, widgetPdf } from "./pdf-widget";

test("PDF editable combo accepts custom values alongside listed options #2448", async ({
  page,
}, info) => {
  await page.goto("/");
  const picker = page.locator("#file-picker");
  await picker.setInputFiles(
    widgetPdf("/FT /Ch /T (Editable) /Ff 393216 /Opt [(Small)(Large)] /V (Medium)"),
  );
  const input = page.locator('[data-field-name="Editable"]');
  await expect(input).toHaveValue("Medium");
  await expect(page.locator('datalist option[value="Large"]')).toHaveCount(1);
  await input.fill("Extra");
  await input.blur();
  const path = await save(page, info, "custom.pdf");
  await page.reload();
  await picker.setInputFiles(path);
  await expect(input).toHaveValue("Extra");
  await evidence(page, 2448);
  await expect(await reopenFlattened(page)).toContainText("Extra");
});

test("Editable PDF combo keeps the label for an existing export code #2448", async ({
  page,
}, info) => {
  await page.goto("/");
  const picker = page.locator("#file-picker");
  await picker.setInputFiles(
    widgetPdf("/FT /Ch /T (Size) /Ff 393216 /Opt [[(S)(Small)] [(L)(Large)]] /V (S)"),
  );
  const input = page.locator('[data-field-name="Size"]');
  await expect(input).toHaveValue("Small");
  await input.fill("Large");
  await input.blur();
  const path = await save(page, info, "listed.pdf");
  await page.reload();
  await picker.setInputFiles(path);
  await expect(input).toHaveValue("Large");
  await expect(await reopenFlattened(page)).toContainText("Large");
});
