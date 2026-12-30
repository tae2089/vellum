import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { buildXfaPdf } from "../../packages/core/tests/xfa-pdf-fixture";

test("XFA saved text keeps its authored spaces when displayed in the viewer #4204", async ({
  page,
}) => {
  const value = "     Hi     there     ";
  const pdf = buildXfaPdf(`<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">
    <template><field name="message" x="42pt" y="45pt" w="320pt" h="30pt"><ui><textEdit/></ui></field></template>
    <xfa:datasets><xfa:data><message>Old</message></xfa:data></xfa:datasets>
  </xdp:xdp>`);
  await page.goto("/");
  const converted = await page.evaluate(
    async ({ writer, converter, bytes, value }) => {
      const { saveXfaValuesToPdf } = await import(writer);
      const { convertXfaToAcroFormPdf } = await import(converter);
      const saved = saveXfaValuesToPdf(Uint8Array.from(bytes), { message: value });
      return Array.from(convertXfaToAcroFormPdf(saved.bytes).bytes) as number[];
    },
    {
      writer: `/@fs/${resolve("packages/core/dist/xfa-writer.js")}`,
      converter: `/@fs/${resolve("packages/core/dist/xfa-convert.js")}`,
      bytes: Array.from(pdf),
      value,
    },
  );
  await page.locator("#file-picker").setInputFiles({
    name: "converted-xfa-whitespace.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(converted),
  });
  await expect(page.locator('input[data-field-name="message"]')).toHaveValue(value);
});
