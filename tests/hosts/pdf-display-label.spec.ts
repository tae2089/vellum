import { expect, test } from "@playwright/test";
import { evidence } from "./edit-fixture";
import { reopenFlattened, widgetPdf } from "./pdf-widget";

for (const edited of [false, true]) {
  test(`PDF combo prints the display name, edited=${edited} #2444`, async ({ page }) => {
    await page.goto("/");
    await page
      .locator("#file-picker")
      .setInputFiles(
        widgetPdf(
          "/FT /Ch /T (City) /Ff 131072 /Opt [[(NY)(New York)] [(LA)(Los Angeles)]] /V (NY)",
        ),
      );
    const select = page.locator('[data-field-name="City"]');
    await expect(select).toHaveValue("NY");
    if (edited) await select.selectOption("LA");
    const text = await reopenFlattened(page);
    await expect(text).toContainText(edited ? "Los Angeles" : "New York");
    await expect(text).not.toContainText(edited ? "LA" : "NY");
    if (edited) await evidence(page, 2444);
  });
}
