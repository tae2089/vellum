import { expect, test } from "@playwright/test";
import { button } from "../edit-fixture";
import { captureSheet } from "../xlsx-style-fixture";

function pdf(rotate: number) {
  const text = "BT /F1 18 Tf 60 438 Td (Rotated page text) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 600] /Rotate ${rotate} /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>`,
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let body = "%PDF-1.4\n";
  const offsets = objects.map((object, i) => {
    const at = body.length;
    body += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return String(at).padStart(10, "0");
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  body += offsets.map((at) => `${at} 00000 n \n`).join("");
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

for (const rotate of [90, 270]) {
  test(`#2589 the text layer of a /Rotate ${rotate} page lies on its text`, async ({
    page: p,
  }, info) => {
    await p.goto("/");
    await p
      .locator("#file-picker")
      .setInputFiles({ name: "r.pdf", mimeType: "application/pdf", buffer: pdf(rotate) });
    await expect(button(p, "Page 1")).toBeVisible();
    const span = p.locator(".text-layer span").first();
    await expect(span).toHaveText("Rotated page text");
    const size = await span.evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize));
    expect(size).toBeLessThan(40);
    const box = await span.boundingBox();
    if (!box) throw new Error("no span box");
    expect(box.height).toBeGreaterThan(box.width * 4);
    // The drawn glyphs are inside the box.
    const inside = await p.screenshot({ clip: box });
    const dark = await p.evaluate(async (data) => {
      const blob = await (await fetch(`data:image/png;base64,${data}`)).blob();
      const image = await createImageBitmap(blob);
      const context = new OffscreenCanvas(image.width, image.height).getContext("2d");
      context?.drawImage(image, 0, 0);
      const pixels = context?.getImageData(0, 0, image.width, image.height).data ?? [];
      return pixels.filter((v, i) => i % 4 === 0 && v < 100).length;
    }, inside.toString("base64"));
    expect(dark).toBeGreaterThan(100);
    await span.selectText();
    if (rotate === 90) await captureSheet(p, info, 2589);
  });
}
