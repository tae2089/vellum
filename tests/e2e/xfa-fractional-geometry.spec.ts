import path from "node:path";
import { expect, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { editMetadataPdf } from "./pdf-edit-metadata-fixture";
import { replaceDocument } from "./replace-document";

test("#4207 converted XFA uses fractional field bounds when displayed", async ({ page }) => {
  const xml = `<template><subform layout="position">
    <field name="reference" x=".68in" y="223pt" w="270pt" h=".44in">
      <ui><textEdit/></ui><value><text>Q4-2026</text></value>
    </field>
  </subform></template>`;
  const xfa = editMetadataPdf(xml);

  await page.goto("/");
  const converted = await page.evaluate(
    async ({ api, bytes }) => {
      const { convertXfaToAcroFormPdf }: typeof import("../../packages/core/src/index.js") =
        await import(api);
      const result = convertXfaToAcroFormPdf(new Uint8Array(bytes));
      return { bytes: Array.from(result.bytes), fallback: result.summary.fallbackLayoutCount };
    },
    {
      api: `/@fs/${path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/")}`,
      bytes: Array.from(xfa),
    },
  );
  expect(converted.fallback).toBe(0);

  const viewer = page.locator("vellum-viewer");
  await replaceDocument(viewer, {
    name: "converted-xfa.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(converted.bytes),
  });
  await expect(viewer.locator('input[data-field-name="reference"]')).toHaveValue("Q4-2026");
  const rect = await viewer.evaluate(async (el) => {
    const fields = await (el as VellumViewerElement).getEngine().getFormFields(0);
    return fields.find((field) => field.name === "reference")?.rect;
  });
  expect(rect?.left).toBeCloseTo((0.68 * 72) / 540, 4);
  expect(rect?.top).toBeCloseTo(223 / 360, 4);
  expect(rect?.height).toBeCloseTo((0.44 * 72) / 360, 4);
  expect(rect?.width).toBeCloseTo(270 / 540, 4);
});
