import { readFile } from "node:fs/promises";
import { expect, type Page, type TestInfo } from "@playwright/test";
import { pressMore } from "../../more-menu";
import { button } from "../edit-fixture";

/** A one-page 500×600 PDF with "Reference" at (60, 438) and the given annotations. */
export function annotationPdf(annots: readonly string[]) {
  const refs = annots.map((_, i) => `${6 + i} 0 R`).join(" ");
  const text = "BT /F1 18 Tf 60 438 Td (Reference) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 600] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> /Annots [${refs}] >>`,
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ...annots,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => {
    const at = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return String(at).padStart(10, "0");
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.map((at) => `${at} 00000 n \n`).join("");
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}

export async function openPdf(p: Page, buffer: Buffer) {
  await p.goto("/");
  await p
    .locator("#file-picker")
    .setInputFiles({ name: "annots.pdf", mimeType: "application/pdf", buffer });
  await expect(button(p, "Page 1")).toBeVisible();
  await expect(p.locator(".annot-item").first()).toBeVisible();
}

async function downloaded(p: Page, info: TestInfo, name: string, press: () => Promise<void>) {
  const download = p.waitForEvent("download");
  await press();
  const path = info.outputPath(name);
  await (await download).saveAs(path);
  return readFile(path);
}

export const savePdf = (p: Page, info: TestInfo) =>
  downloaded(p, info, "saved.pdf", () => button(p, "Save PDF").click());

export const exportXfdf = async (p: Page, info: TestInfo) =>
  (await downloaded(p, info, "annots.xfdf", () => pressMore(p, "export-xfdf"))).toString("utf8");

/** Share of near-black pixels of what the page shows inside an element's box. */
export async function darkShare(p: Page, selector: string) {
  const box = await p.locator(selector).first().boundingBox();
  if (!box) throw new Error(`no box for ${selector}`);
  const png = await p.screenshot({ clip: box });
  return p.evaluate(async (data) => {
    const blob = await (await fetch(`data:image/png;base64,${data}`)).blob();
    const image = await createImageBitmap(blob);
    const context = new OffscreenCanvas(image.width, image.height).getContext("2d");
    context?.drawImage(image, 0, 0);
    const pixels = context?.getImageData(0, 0, image.width, image.height).data ?? [];
    let dark = 0;
    for (let i = 0; i < pixels.length; i += 4)
      if ((pixels[i] ?? 0) + (pixels[i + 1] ?? 0) + (pixels[i + 2] ?? 0) < 240) dark++;
    return dark / (image.width * image.height);
  }, png.toString("base64"));
}
