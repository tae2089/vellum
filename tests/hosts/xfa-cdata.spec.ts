import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { buildXfaPdf } from "../../packages/core/tests/xfa-pdf-fixture";

test("converted XFA shows literal CDATA in a dataset value and choice option #4203", async ({
  page,
}) => {
  const pdf = buildXfaPdf(`<template>
    <field name="dataset" x="42pt" y="32pt" w="320pt" h="30pt"><ui><textEdit/></ui></field>
    <field name="choice" x="42pt" y="75pt" w="320pt" h="30pt">
      <ui><choiceList/></ui>
      <value><text>Literal <![CDATA[&lt;]]></text></value>
      <items><text>Entity &lt;</text><text>Literal <![CDATA[&lt;]]></text></items>
    </field>
  </template>
  <xfa:datasets><xfa:data>
    <dataset>Entity: &lt; | CDATA: <![CDATA[&lt;]]> | Once: &amp;lt;</dataset>
  </xfa:data></xfa:datasets>`);
  await page.goto("/");
  const converted = await page.evaluate(
    async ({ url, bytes }) => {
      const { convertXfaToAcroFormPdf } = await import(url);
      return Array.from(convertXfaToAcroFormPdf(Uint8Array.from(bytes)).bytes) as number[];
    },
    { url: `/@fs/${resolve("packages/core/dist/xfa-convert.js")}`, bytes: Array.from(pdf) },
  );
  await page.locator("#file-picker").setInputFiles({
    name: "converted-xfa-cdata.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(converted),
  });
  await expect(page.locator('input[data-field-name="dataset"]')).toHaveValue(
    "Entity: < | CDATA: &lt; | Once: &lt;",
  );
  const choice = page.locator('select[data-field-name="choice"]');
  await expect(choice).toHaveValue("Literal &lt;");
  await expect(choice.locator("option")).toHaveText(["Entity <", "Literal &lt;"]);
});
