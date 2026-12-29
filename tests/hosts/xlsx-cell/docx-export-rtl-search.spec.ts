import { expect, test } from "@playwright/test";
import { buildStoredZip } from "../../../packages/core/src/adapters/docx/docx-serializer.js";
import { button } from "../edit-fixture";
import { captureSheet } from "../xlsx-style-fixture";
import { loadExporter } from "./docx-export-load";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

function docx() {
  const xml = `<w:document xmlns:w="${W}"><w:body><w:p><w:bdo w:val="rtl"><w:r><w:t>abcdef</w:t></w:r></w:bdo></w:p></w:body></w:document>`;
  return Array.from(
    buildStoredZip([{ name: "word/document.xml", data: new TextEncoder().encode(xml) }]),
  );
}

test("#3559 an exported PDF finds overridden text in its reading order", async ({
  page: p,
}, info) => {
  await p.goto("/");
  await loadExporter(p);
  const pdf = await p.evaluate(
    (bytes) =>
      (
        window as unknown as { vellumExport: { exportDocx(b: number[]): Promise<number[]> } }
      ).vellumExport.exportDocx(bytes),
    docx(),
  );
  await p
    .locator("#file-picker")
    .setInputFiles({ name: "a.pdf", mimeType: "application/pdf", buffer: Buffer.from(pdf) });
  await expect(button(p, "Page 1")).toBeVisible();
  await captureSheet(p, info, 3559);
  await button(p, "Search").click();
  await p.locator(".search-input").fill("abc");
  await p.locator(".search-bar").getByRole("button", { name: "Search", exact: true }).click();
  await expect(p.locator(".search-count")).toContainText("1 / 1");
});
