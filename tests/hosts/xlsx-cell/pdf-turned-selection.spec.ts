import { expect, test } from "@playwright/test";
import { button } from "../edit-fixture";
import { captureSheet } from "../xlsx-style-fixture";

function pdf() {
  const content =
    "BT /F1 24 Tf 0 1 -1 0 150 100 Tm (ABCDEFGHIJ) Tj ET BT /F1 24 Tf 0 -1 1 0 300 300 Tm (KLMNOPQRST) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 400] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let body = "%PDF-1.4\n";
  const offsets = objects.map((o, i) => {
    const at = body.length;
    body += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return String(at).padStart(10, "0");
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${o} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

test("#3479 a line written up or down is selected the way it reads", async ({ page: p }, info) => {
  await p.goto("/");
  await p
    .locator("#file-picker")
    .setInputFiles({ name: "a.pdf", mimeType: "application/pdf", buffer: pdf() });
  await expect(button(p, "Page 1")).toBeVisible();
  await expect(p.locator(".text-layer span").first()).toBeAttached();
  await expect(p.locator(".text-layer span")).toHaveText(["ABCDEFGHIJ", "KLMNOPQRST"]);
  const page = await p.locator(".text-layer").first().boundingBox();
  if (!page) throw new Error("no page");
  const k = page.width / 400;
  const at = (x: number, y: number) => [page.x + x * k, page.y + (400 - y) * k] as const;
  for (const [from, to, want] of [
    // The first three letters of each word, dragged along the way it reads.
    [at(143, 101), at(143, 149), "ABC"],
    [at(307, 299), at(307, 250), "KLM"],
  ] as const) {
    await p.evaluate(() => getSelection()?.removeAllRanges());
    await p.mouse.move(...from);
    await p.mouse.down();
    await p.mouse.move(...to, { steps: 10 });
    await p.mouse.up();
    await expect.poll(() => p.evaluate(() => String(getSelection()))).toBe(want);
  }
  await captureSheet(p, info, 3479);
});
