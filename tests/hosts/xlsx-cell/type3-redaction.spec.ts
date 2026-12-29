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
