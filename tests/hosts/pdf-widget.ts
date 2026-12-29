import { expect, type Page } from "@playwright/test";
import { pressFlatten } from "../more-menu";
// Minimal AcroForm with a single widget and no appearance stream.
export function widgetPdf(field: string) {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R /AcroForm 4 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << >> /Annots [5 0 R] >>",
    "<< /Fields [5 0 R] /NeedAppearances true /DR << /Font << /Helv 6 0 R >> >> /DA (/Helv 14 Tf 0 g) >>",
    `<< /Type /Annot /Subtype /Widget /P 3 0 R /F 4 /Rect [50 600 410 660] /DA (/Helv 14 Tf 0 g) ${field} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = "%PDF-1.7\n";
  const offsets = objects.map((body, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return `${String(offset).padStart(10, "0")} 00000 n \n`;
  });
  const end = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join("")}`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${end}\n%%EOF\n`;
  return { name: "widget.pdf", mimeType: "application/pdf", buffer: Buffer.from(pdf, "latin1") };
}

export async function reopenFlattened(page: Page) {
  const download = page.waitForEvent("download");
  await pressFlatten(page);
  const path = await (await download).path();
  await page.reload();
  await page.locator("#file-picker").setInputFiles(path);
  const text = page.locator('.page-slot[data-page="0"] .text-layer');
  await expect(text).toBeAttached();
  return text;
}
