import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { buildXfaPdf } from "../../packages/core/tests/xfa-pdf-fixture";

test("the XFA read-only form does not show template fields from dataset XML #4206", async ({
  page,
}) => {
  const pdf =
    buildXfaPdf(`<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/" xmlns:d="http://www.xfa.org/schema/xfa-data/1.0/">
    <template><field name="real">
      <caption><value><text>Real question</text></value></caption>
      <value><text>Real answer</text></value>
    </field></template>
    <d:datasets><d:data><field name="fake">Dataset text</field></d:data></d:datasets>
  </xdp:xdp>`);
  await page.goto("/");
  await page.evaluate(
    async ({ core, formBuilder, bytes }) => {
      const { extractXfaXmlFromPdf, parseXfaXml } = await import(core);
      await import(formBuilder);
      const panel = document.createElement("vellum-form-builder") as HTMLElement & {
        xfaFields: unknown[];
      };
      panel.xfaFields = parseXfaXml(extractXfaXmlFromPdf(Uint8Array.from(bytes)) ?? "").fields;
      document.body.prepend(panel);
    },
    {
      core: `/@fs/${resolve("packages/core/dist/index.js")}`,
      formBuilder: `/@fs/${resolve("packages/ui/dist/components/form-builder.js")}`,
      bytes: Array.from(pdf),
    },
  );
  await expect(page.locator('[data-xfa-field="real"]')).toContainText("Real answer");
  await expect(page.locator('[data-xfa-field="field"]')).toContainText("Dataset text");
  await expect(page.locator("[data-xfa-field]")).toHaveCount(2);
  await expect(page.locator('[data-xfa-field="fake"]')).toHaveCount(0);
});
