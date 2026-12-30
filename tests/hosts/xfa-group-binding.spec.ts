import { resolve } from "node:path";
import { expect, test } from "@playwright/test";

test("the XFA read-only form shows each group's own price #4198", async ({ page }) => {
  const xml = `
    <template>
      <subform name="shipping"><field name="price">
        <caption><value><text>Shipping price</text></value></caption>
        <value><text>250</text></value>
      </field></subform>
      <subform name="billing"><field name="price">
        <caption><value><text>Billing price</text></value></caption>
      </field></subform>
    </template>
    <xfa:datasets><xfa:data><billing><price>100</price></billing></xfa:data></xfa:datasets>
  `;

  await page.goto("/");
  await page.evaluate(
    async ({ core, formBuilder, xml }) => {
      const { parseXfaXml } = await import(core);
      await import(formBuilder);
      const panel = document.createElement("vellum-form-builder") as HTMLElement & {
        xfaFields: unknown[];
      };
      panel.xfaFields = parseXfaXml(xml).fields;
      document.body.prepend(panel);
    },
    {
      core: `/@fs/${resolve("packages/core/dist/index.js")}`,
      formBuilder: `/@fs/${resolve("packages/ui/dist/components/form-builder.js")}`,
      xml,
    },
  );

  const panel = page.locator("vellum-form-builder");
  const rows = panel.locator('[data-xfa-field="price"]');
  await expect(rows).toHaveCount(2);
  await expect(rows.filter({ hasText: "Shipping price" })).toContainText("250");
  await expect(rows.filter({ hasText: "Billing price" })).toContainText("100");
});
