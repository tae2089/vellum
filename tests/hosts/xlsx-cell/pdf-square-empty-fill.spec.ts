import { expect, test } from "@playwright/test";
import { button } from "../edit-fixture";
import { captureSheet } from "../xlsx-style-fixture";

/** A red square with no `/AP`, its interior colour written as `written`. */
function pdf(written: string) {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 600] /Contents 4 0 R /Annots [5 0 R] >>",
    "<< /Length 2 >>\nstream\n()\nendstream",
    `<< /Type /Annot /Subtype /Square /Rect [100 350 400 550] /C [1 0 0] ${written} >>`,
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

test("#3474 a square with an empty interior colour is not painted black", async ({
  page: p,
}, info) => {
  await p.goto("/");
  await p
    .locator("#file-picker")
    .setInputFiles({ name: "a.pdf", mimeType: "application/pdf", buffer: pdf("/IC []") });
  await expect(button(p, "Page 1")).toBeVisible();
  // The annotation is imported and drawn by the viewer, with no fill of its own.
  const square = p.locator(".annot-rect").first();
  await expect(square).toBeVisible();
  await captureSheet(p, info, 3474);
  // An unfilled square has no background of its own; `/IC []` used to give it a black one.
  expect(await square.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(
    "rgba(0, 0, 0, 0)",
  );
});
