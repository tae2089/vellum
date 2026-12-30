import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { buildXfaPdf } from "../../packages/core/tests/xfa-pdf-fixture";

test("an aliased XFA PDF reads and updates its own data in the read-only form #4199", async ({
  page,
}) => {
  const pdf =
    buildXfaPdf(`<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/" xmlns:d="http://www.xfa.org/schema/xfa-data/1.0/">
    <template><field name="a">
      <caption><value><text>Reference code</text></value></caption>
      <value><text>No saved value</text></value>
    </field></template>
    <d:datasets><d:data><a>Original reference</a></d:data></d:datasets>
  </xdp:xdp>`);

  await page.goto("/");
  await page.evaluate(
    async ({ core, formBuilder, bytes }) => {
      const { extractXfaXmlFromPdf, parseXfaXml, saveXfaValuesToPdf } = await import(core);
      await import(formBuilder);
      const original = Uint8Array.from(bytes);
      const updated = saveXfaValuesToPdf(original, { a: "Updated reference" }).bytes;
      for (const [state, source] of [
        ["original", original],
        ["updated", updated],
      ] as const) {
        const panel = document.createElement("vellum-form-builder") as HTMLElement & {
          xfaFields: unknown[];
        };
        panel.dataset.revision = state;
        panel.xfaFields = parseXfaXml(extractXfaXmlFromPdf(source) ?? "").fields;
        document.body.prepend(panel);
      }
    },
    {
      core: `/@fs/${resolve("packages/core/dist/index.js")}`,
      formBuilder: `/@fs/${resolve("packages/ui/dist/components/form-builder.js")}`,
      bytes: Array.from(pdf),
    },
  );
  await expect(page.locator('[data-revision="original"] [data-xfa-field="a"]')).toContainText(
    "Original reference",
  );
  await expect(page.locator('[data-revision="updated"] [data-xfa-field="a"]')).toContainText(
    "Updated reference",
  );
});
