import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { buildXfaPdf } from "../../packages/core/tests/xfa-pdf-fixture";

test("XFA saves and reloads a first dataset after a comment with a decoy XDP close tag #4201", async ({
  page,
}) => {
  const pdf = buildXfaPdf(`<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">
    <template><field name="a">
      <caption><value><text>Reference code</text></value></caption>
      <value><text>No saved reference</text></value>
    </field></template>
    <!-- </xdp:xdp> -->
  </xdp:xdp>`);
  await page.goto("/");
  await page.evaluate(
    async ({ core, formBuilder, bytes }) => {
      const { extractXfaXmlFromPdf, parseXfaXml, saveXfaValuesToPdf } = await import(core);
      await import(formBuilder);
      const updated = saveXfaValuesToPdf(Uint8Array.from(bytes), { a: "New reference" });
      const panel = document.createElement("vellum-form-builder") as HTMLElement & {
        xfaFields: unknown[];
      };
      panel.xfaFields = parseXfaXml(extractXfaXmlFromPdf(updated.bytes) ?? "").fields;
      document.body.prepend(panel);
    },
    {
      core: `/@fs/${resolve("packages/core/dist/index.js")}`,
      formBuilder: `/@fs/${resolve("packages/ui/dist/components/form-builder.js")}`,
      bytes: Array.from(pdf),
    },
  );
  await expect(page.locator('[data-xfa-field="a"]')).toContainText("New reference");
});
