import { expect, type Page, type TestInfo } from "@playwright/test";
import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";
import { button } from "./edit-fixture";

export const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
export const cell = (text: string, props = "") =>
  `<w:tc><w:tcPr>${props}</w:tcPr>${paragraph(text)}</w:tc>`;
export const table = (body: string, props = "", widths = [3000, 3000]) =>
  `<w:tbl><w:tblPr>${props}</w:tblPr><w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join("")}</w:tblGrid>${body}</w:tbl>`;

export async function openTable(p: Page, body: string) {
  const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`;
  const buffer = Buffer.from(
    buildStoredZip([{ name: "word/document.xml", data: new TextEncoder().encode(xml) }]),
  );
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles({
    name: "table.docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    buffer,
  });
  await expect(button(p, "Page 1")).toBeVisible();
  const canvas = p.locator(".viewport canvas").first();
  await expect
    .poll(() =>
      canvas.evaluate(
        (c: HTMLCanvasElement) =>
          c.width > 0 && c.height > 0 && c.getContext("2d")?.getImageData(4, 4, 1, 1).data[3],
      ),
    )
    .toBe(255);
  // The page bar floats over the page. Its rounded corners differ by a pixel between runs.
  await p.locator(".viewer-dock").evaluate((bar: HTMLElement) => {
    bar.style.visibility = "hidden";
  });
  return canvas;
}
export async function captureTable(p: Page, info: TestInfo, n: number) {
  if (process.env.VELLUM_EVIDENCE && info.project.name === "wc")
    await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/${n}.png` });
}
