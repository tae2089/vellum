import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { buildXfaPdf } from "../../packages/core/tests/xfa-pdf-fixture";

test("XFA saves and reloads a field whose closing tag contains XML whitespace #4202", async ({
  page,
}) => {
  const pdf = buildXfaPdf(`<xfa:datasets><xfa:data>
    <a>Original reference</a\t\n ><b>Neighbor</b>
  </xfa:data   ></xfa:datasets>`);
  await page.goto("/");
  await page.evaluate(
    async ({ core, formBuilder, bytes }) => {
      const { extractXfaXmlFromPdf, parseXfaXml, saveXfaValuesToPdf } = await import(core);
      await import(formBuilder);
      const updated = saveXfaValuesToPdf(Uint8Array.from(bytes), { a: "Updated reference" });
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
  await expect(page.locator('[data-xfa-field="a"]')).toContainText("Updated reference");
  await expect(page.locator('[data-xfa-field="b"]')).toContainText("Neighbor");
});
