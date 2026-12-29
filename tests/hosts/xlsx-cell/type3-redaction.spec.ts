import { expect, test } from "@playwright/test";
import { button, openFile, sample } from "../edit-fixture";
import { captureSheet } from "../xlsx-style-fixture";

function encodeAscii85(input: string): string {
  const bytes = Buffer.from(input, "latin1");
  let out = "";
  for (let i = 0; i < bytes.length; i += 4) {
    const chunk = Math.min(4, bytes.length - i);
    let val = 0;
    for (let j = 0; j < 4; j++) val = val * 256 + (j < chunk ? (bytes[i + j] ?? 0) : 0);
    if (chunk === 4 && val === 0) {
      out += "z";
      continue;
    }
    const digits: string[] = [];
    for (let j = 4; j >= 0; j--) {
      digits[j] = String.fromCharCode(33 + (val % 85));
      val = Math.floor(val / 85);
    }
    out += digits.slice(0, chunk + 1).join("");
  }
  return `${out}~>`;
}

function makeAscii85Type3Pdf(): Uint8Array {
  const encoded = encodeAscii85("BT /F1 20 Tf 20 100 Td (aaaa) Tj ET");
  const contentStream = `<< /Filter /ASCII85Decode /Length ${encoded.length} >>\nstream\n${encoded}\nendstream`;
  const charProc = "750 0 d0 0 0 750 750 re f";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    contentStream,
    "<< /Type /Font /Subtype /Type3 /FontBBox [0 0 750 750] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << /a 6 0 R >> /Encoding << /Differences [97 /a] >> /FirstChar 97 /LastChar 97 /Widths [750] /Resources << >> >>",
    `<< /Length ${charProc.length} >>\nstream\n${charProc}\nendstream`,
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

test("#3946 redacting a Type 3 page preserves unmasked searchable text without warning", async ({
  page: p,
}) => {
  await openFile(p, sample);
  await button(p, "Search").click();
  await p.locator(".search-input").fill("다람쥐");
  await p.locator(".search-input").press("Enter");
  await expect(p.getByText("1 / 1")).toBeVisible();
  await button(p, "Redact Matches").click();
  const confirm = p.getByRole("dialog").getByRole("button").last();
  if (await confirm.isVisible()) await confirm.click();
  await expect(button(p, "Redact Matches")).toBeDisabled({ timeout: 20_000 });
  await expect(p.getByTestId("document-warnings-banner")).toHaveCount(0);
  await p.locator(".search-input").fill("쳇바퀴");
  await p.locator(".search-input").press("Enter");
  await expect(p.getByText("1 / 1")).toBeVisible();
  await p.locator(".search-input").fill("다람쥐");
  await p.locator(".search-input").press("Enter");
  await expect(p.getByText("No results")).toBeVisible();
  await expect(p.getByTestId("document-warnings-banner")).toHaveCount(0);
});

test("#2538 redacting an unsupported Type 3 filter page says its text became an image", async ({
  page: p,
}, info) => {
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles({
    name: "type3-ascii85.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(makeAscii85Type3Pdf()),
  });
  await expect(button(p, "Page 1")).toBeVisible();
  await button(p, "Search").click();
  await p.locator(".search-input").fill("aaaa");
  await p.locator(".search-input").press("Enter");
  await expect(p.getByText("1 / 1")).toBeVisible();
  await button(p, "Redact Matches").click();
  const confirm = p.getByRole("dialog").getByRole("button").last();
  if (await confirm.isVisible()) await confirm.click();
  const banner = p.getByTestId("document-warnings-banner");
  await expect(banner).toBeVisible({ timeout: 20_000 });
  await banner.getByRole("button", { name: "Show details" }).click();
  await expect(banner).toContainText("searched, selected or copied");
  await captureSheet(p, info, 2538);
});

function makeRemainingNotePdf(): Uint8Array {
  const p1 = "BT /F1 20 Tf 20 200 Td (SECRET) Tj ET\nBT /F1 20 Tf 20 120 Td (KEEP) Tj ET";
  const p2 = "BT /F1 14 Tf 20 200 Td (PageTwo) Tj ET";
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Contents 5 0 R /Resources << /Font << /F1 7 0 R >> >> >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Contents 6 0 R /Resources << /Font << /F1 7 0 R >> >> /Annots [8 0 R] >>",
    `<< /Length ${p1.length} >>\nstream\n${p1}\nendstream`,
    `<< /Length ${p2.length} >>\nstream\n${p2}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Annot /Subtype /Text /Rect [20 20 50 50] /Contents (Unredacted SECRET note) >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objs.map((body, i) => {
    const at = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return String(at).padStart(10, "0");
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.map((at) => `${at} 00000 n \n`).join("");
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}

test("#3966 pre-save review dialog reports page-2 remaining note with zero PII", async ({
  page: p,
}) => {
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles({
    name: "remaining-note.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(makeRemainingNotePdf()),
  });
  await expect(button(p, "Page 1")).toBeVisible();
  await button(p, "Search").click();
  await p.locator(".search-input").fill("SECRET");
  await p.locator(".search-input").press("Enter");
  await expect(p.getByText("1 / 1")).toBeVisible();
  await button(p, "Redact Matches").click();
  const confirm = p.getByRole("dialog").getByRole("button").last();
  if (await confirm.isVisible()) await confirm.click();
  const banner = p.getByTestId("document-warnings-banner");
  await expect(banner).toBeVisible({ timeout: 20_000 });
  await banner.getByRole("button", { name: "Show details" }).click();
  await expect(banner).toContainText("note on page 2");
  await expect(banner).not.toContainText("SECRET");

  await button(p, "Save PDF").click();
  const review = p.locator('dialog[data-action="remaining-redaction-dialog"]');
  await expect(review).toBeVisible();
  await expect(review).toContainText("Note (Page 2)");
  await expect(review).not.toContainText("SECRET");
  await review.locator('button[data-action="goto-redact"]').click();
  await expect(review).toHaveCount(0);
  await expect(button(p, "Page 2")).toBeVisible();

  await button(p, "Save PDF").click();
  await expect(review).toBeVisible();
  await review.locator('button[data-action="continue"]').click();
  await expect(review).toHaveCount(0);
});
