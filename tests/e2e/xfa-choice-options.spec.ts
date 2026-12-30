import path from "node:path";
import { expect, test } from "@playwright/test";
import { editMetadataPdf } from "./pdf-edit-metadata-fixture";
import { replaceDocument } from "./replace-document";

test("#4208 converted XFA keeps real empty options in the viewer", async ({ page }) => {
  const xml = `<template><subform layout="position">
    <field name="reviewOwner" x="49pt" y="223pt" w="270pt" h="32pt">
      <ui><choiceList/></ui>
      <items><text/><text>A</text><text></text><text>B</text></items>
    </field>
  </subform></template>`;
  await page.goto("/");
  const converted = await page.evaluate(
    async ({ api, bytes }) => {
      const { convertXfaToAcroFormPdf }: typeof import("../../packages/core/src/index.js") =
        await import(api);
      return Array.from(convertXfaToAcroFormPdf(new Uint8Array(bytes)).bytes);
    },
    {
      api: `/@fs/${path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/")}`,
      bytes: Array.from(editMetadataPdf(xml)),
    },
  );

  const viewer = page.locator("vellum-viewer");
  await replaceDocument(viewer, {
    name: "converted-xfa.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(converted),
  });
  const choices = viewer.locator('select[data-field-name="reviewOwner"]');
  await expect(choices).toBeVisible();
  await expect(choices.locator("option")).toHaveText(["", "A", "", "B"]);
  await expect(choices.locator("[data-placeholder]")).toHaveCount(0);
  await choices.selectOption({ index: 0 });
  await expect(choices).toHaveValue("");
  await choices.selectOption({ index: 3 });
  await expect(choices).toHaveValue("B");
});
