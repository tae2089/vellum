import { expect, test } from "@playwright/test";
import { button } from "../edit-fixture";
import { captureSheet } from "../xlsx-style-fixture";

function pdf() {
  const boxes = ["200 240] /UserUnit 1", "200 240] /UserUnit 2", "400 480] /UserUnit 1"];
  const text = "BT /F1 20 Tf 20 100 Td (Sample) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >>",
    ...boxes.map(
      (box) =>
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${box} /Contents 6 0 R /Resources << /Font << /F1 7 0 R >> >> >>`,
    ),
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let body = "%PDF-1.7\n";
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

test("#2468 a page with /UserUnit 2 is shown at its real size", async ({ page: p }, info) => {
  await p.goto("/");
  await p
    .locator("#file-picker")
    .setInputFiles({ name: "units.pdf", mimeType: "application/pdf", buffer: pdf() });
  await expect(button(p, "Page 1")).toBeVisible();
  const widths = () =>
    p
      .locator(".page-slot")
      .evaluateAll((slots) => slots.map((s) => Math.round(s.getBoundingClientRect().width)));
  await expect.poll(widths).toEqual([200, 400, 400]);
  await captureSheet(p, info, 2468);
});
