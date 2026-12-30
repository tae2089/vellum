import { expect, type Page, type TestInfo } from "@playwright/test";
import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";
import { button } from "./edit-fixture";

export async function openStyledSheet(
  p: Page,
  styles: string,
  sheet: string,
  workbook: string | boolean = false,
) {
  const definedNames = typeof workbook === "string" ? workbook : "";
  const date1904 = workbook === true;
  const ns = "http://schemas.openxmlformats.org";
  const main = `${ns}/spreadsheetml/2006/main`;
  const rel = `${ns}/officeDocument/2006/relationships`;
  const files = {
    "[Content_Types].xml": `<Types xmlns="${ns}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>`,
    "xl/workbook.xml": `<workbook xmlns="${main}" xmlns:r="${rel}">${date1904 ? '<workbookPr date1904="1"/>' : ""}<sheets><sheet name="Styles" sheetId="1" r:id="rId1"/></sheets>${definedNames}</workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${ns}/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${rel}/styles" Target="styles.xml"/></Relationships>`,
    "xl/styles.xml": `<styleSheet xmlns="${main}">${styles}</styleSheet>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${main}">${sheet}</worksheet>`,
  };
  const bytes = buildStoredZip(
    Object.entries(files).map(([name, content]) => ({
      name,
      data: new TextEncoder().encode(content),
    })),
  );
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles({
    name: "styles.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: Buffer.from(bytes),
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
  return canvas;
}

export async function captureSheet(p: Page, info: TestInfo, n: number) {
  if (process.env.VELLUM_EVIDENCE && info.project.name === "wc")
    await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/${n}.png` });
}
