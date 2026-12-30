import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { buildXfaPdf } from "../../packages/core/tests/xfa-pdf-fixture";

test("the converted XFA field renders with its actual name and position #4205", async ({
  page,
}) => {
  const pdf = buildXfaPdf(`<template>
    <field desc=" name='fake' x='99pt'" name="real" x="4pt" y="30pt" w="120pt" h="26pt">
      <value><text>XFA field</text></value>
    </field>
  </template>`);
  await page.goto("/");
  const converted = await page.evaluate(
    async ({ url, bytes }) => {
      const { convertXfaToAcroFormPdf } = await import(url);
      return Array.from(convertXfaToAcroFormPdf(Uint8Array.from(bytes)).bytes) as number[];
    },
    { url: `/@fs/${resolve("packages/core/dist/xfa-convert.js")}`, bytes: Array.from(pdf) },
  );
  await page.locator("#file-picker").setInputFiles({
    name: "converted-xfa.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(converted),
  });
  const field = page.locator('input[data-field-name="real"]');
  const canvas = page.locator('.page-slot[data-page="0"] canvas');
  await expect(field).toHaveValue("XFA field");
  await expect(page.locator('input[data-field-name="fake"]')).toHaveCount(0);
  const fieldBounds = await field.boundingBox();
  const canvasBounds = await canvas.boundingBox();
  expect(fieldBounds).not.toBeNull();
  expect(canvasBounds).not.toBeNull();
  if (!fieldBounds || !canvasBounds) throw new Error("Missing rendered XFA field or page");
  expect((fieldBounds.x - canvasBounds.x) / canvasBounds.width).toBeCloseTo(4 / 612, 2);
});
