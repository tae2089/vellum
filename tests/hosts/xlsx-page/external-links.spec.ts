import { expect, type Page, test } from "@playwright/test";
import {
  anchored,
  linkedBook,
  linkedDoc,
} from "../../../packages/core/tests/xlsx-page/link-fixtures";
import { captureSheet } from "../xlsx-style-fixture";

async function openLinkFile(p: Page, filename: string, bytes: Uint8Array) {
  await p.goto("/");
  const picker = p.locator("#file-picker");
  await picker.setInputFiles({
    name: filename,
    mimeType: "application/octet-stream",
    buffer: Buffer.from(bytes),
  });
}

test("spreadsheet and document links open the requested external section #2951", async ({
  page: p,
}, info) => {
  await p.addInitScript(() => {
    document.addEventListener("vellum-external-link", (event) => {
      event.preventDefault();
      document.body.dataset.externalLink = (event as CustomEvent<{ uri: string }>).detail.uri;
    });
  });
  for (const [name, bytes] of [
    ["links.docx", linkedDoc()],
    ["links.xlsx", linkedBook()],
  ] as const) {
    await openLinkFile(p, name, bytes);
    const link = p.getByRole("link", { name: anchored });
    await expect(link).toHaveAttribute("href", anchored);
    await link.click();
    await expect(p.locator("body")).toHaveAttribute("data-external-link", anchored);
  }
  await captureSheet(p, info, 2951);
});
