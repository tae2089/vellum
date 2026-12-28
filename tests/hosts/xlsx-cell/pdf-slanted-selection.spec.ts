import { expect, test } from "@playwright/test";
import { button } from "../edit-fixture";
import { captureSheet } from "../xlsx-style-fixture";

function pdf() {
  const content =
    "BT /F1 24 Tf 0.7071 0.7071 -0.7071 0.7071 120 160 Tm (Slanted watermark text) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 500] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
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

test("#3479 a slanted line is selected along its own direction", async ({ page: p }, info) => {
  await p.goto("/");
  await p
    .locator("#file-picker")
    .setInputFiles({ name: "a.pdf", mimeType: "application/pdf", buffer: pdf() });
  await expect(button(p, "Page 1")).toBeVisible();
  const spans = p.locator(".text-layer span");
  await expect(spans).toHaveCount(1);
  await expect(spans.first()).toContainText("Slanted watermark text");
  // Turned 45 degrees: its box on screen is as wide as it is tall, and long.
  const box = await spans.first().boundingBox();
  expect(box?.width).toBeGreaterThan(150);
  expect(Math.abs((box?.width ?? 0) - (box?.height ?? 0))).toBeLessThan(30);
  await spans.first().selectText();
  await captureSheet(p, info, 3479);
});
