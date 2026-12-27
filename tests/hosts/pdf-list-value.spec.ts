import { expect, test } from "@playwright/test";
import { evidence } from "./edit-fixture";
import { reopenFlattened, widgetPdf } from "./pdf-widget";

for (const edited of [false, true]) {
  test(`PDF single choice list prints the selected value, edited=${edited} #2446`, async ({
    page,
  }) => {
    await page.goto("/");
    await page
      .locator("#file-picker")
      .setInputFiles(widgetPdf("/FT /Ch /T (Color) /Opt [(Red)(Blue)(Green)] /V (Blue)"));
    const select = page.locator('[data-field-name="Color"]');
    await expect(select).toHaveValue("Blue");
    if (edited) await select.selectOption("Green");
    const text = await reopenFlattened(page);
    await expect(text).toContainText(edited ? "Green" : "Blue");
    if (edited) await evidence(page, 2446);
  });
}
