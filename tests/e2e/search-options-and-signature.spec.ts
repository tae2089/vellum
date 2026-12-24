import { expect, test } from "@playwright/test";

function buildSignedPdf(contentsHex: string, trailing = ""): Buffer {
  const lines = ["Vellum catalog token 2026-12-24", "This cat sleeps quietly"];
  const stream = `BT /F1 16 Tf 56 720 Td (${lines[0]}) Tj 0 -28 Td (${lines[1]}) Tj ET`;
  const objs = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
    "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    `5 0 obj\n<< /Length ${Buffer.byteLength(stream, "ascii")} >>\nstream\n${stream}\nendstream\nendobj\n`,
  ];

  const header = "%PDF-1.4\n";
  let beforeSig = header;
  const offsets: number[] = [0];
  for (const obj of objs) {
    offsets.push(Buffer.byteLength(beforeSig, "ascii"));
    beforeSig += obj;
  }

  offsets.push(Buffer.byteLength(beforeSig, "ascii"));
  const sigPrefix = "6 0 obj\n<< /Type /Sig /ByteRange ";
  const brSlotLen = 30;
  const midBeforeContents = " /Contents ";
  const contentsToken = `<${contentsHex}>`;
  const sigEnd = " >>\nendobj\n";

  const xrefOffset =
    Buffer.byteLength(beforeSig + sigPrefix, "ascii") +
    brSlotLen +
    midBeforeContents.length +
    contentsToken.length +
    sigEnd.length;

  let xref = `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  const trailer = `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  const afterContents = `${sigEnd}${xref}${trailer}`;

  const off1 = 0;
  const len1 =
    Buffer.byteLength(beforeSig + sigPrefix, "ascii") + brSlotLen + midBeforeContents.length;
  const off2 = len1 + contentsToken.length;
  const len2 = Buffer.byteLength(afterContents, "ascii");
  const brStr = `[${off1} ${len1} ${off2} ${len2}]`.padEnd(brSlotLen, " ");

  return Buffer.from(
    `${beforeSig}${sigPrefix}${brStr}${midBeforeContents}${contentsToken}${afterContents}${trailing}`,
    "ascii",
  );
}

test("exposes Whole Word / Regex search toggles and verifies valid & tampered PDF signatures", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  const validPdf = buildSignedPdf("308006092a864886f70d010702");
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();

  await viewer.locator("#file-picker").setInputFiles({
    name: "signed-valid.pdf",
    mimeType: "application/pdf",
    buffer: validPdf,
  });

  await expect(viewer.locator("text=/ 1")).toBeVisible({ timeout: 15_000 });
  const badge = viewer.locator('button[data-action="toggle-signature-panel"]');
  await expect(badge).toContainText("Signed (Unverified) (1)", { timeout: 15_000 });
  await expect(badge).toHaveClass(/neutral/);
  await badge.click();
  const sigItem = viewer.locator(".sig-item[data-sig-status='unverified']");
  await expect(sigItem).toBeVisible();
  await expect(sigItem.locator("code")).toHaveText(/^[0-9a-f]{64}$/);

  await viewer.getByRole("button", { name: "Search" }).click();
  const wholeWordBtn = viewer.locator('button[data-action="toggle-whole-word"]');
  const regexBtn = viewer.locator('button[data-action="toggle-regex"]');
  const input = viewer.locator(".search-input");

  // Whole Word: "cat" matches "cat", NOT "catalog"
  await wholeWordBtn.click();
  await expect(wholeWordBtn).toHaveAttribute("aria-pressed", "true");
  await input.fill("cat");
  await input.press("Enter");
  await expect(viewer.locator(".search-count")).toContainText("1 / 1", { timeout: 10_000 });

  // Regex: match ISO date in document using Rust lightweight regex engine
  await wholeWordBtn.click();
  await regexBtn.click();
  await expect(regexBtn).toHaveAttribute("aria-pressed", "true");
  await input.fill("\\d\\d\\d\\d-\\d\\d-\\d\\d");
  await viewer.locator(".search-bar").getByRole("button", { name: "Search" }).click();
  await expect(viewer.locator(".search-count")).toContainText("1 / 1", { timeout: 10_000 });

  // Tampered PDF: appending bytes after EOF flips signature status to modified_after_signing
  const tamperedPdf = buildSignedPdf("308006092a864886f70d010702", "%tampered\n");
  await viewer.locator("#file-picker").setInputFiles({
    name: "signed-tampered.pdf",
    mimeType: "application/pdf",
    buffer: tamperedPdf,
  });
  await expect(badge).toContainText("Modified After Signing (1)", { timeout: 15_000 });
  await badge.click();
  await expect(viewer.locator(".sig-item[data-sig-status='modified_after_signing']")).toBeVisible();

  expect(pageErrors).toEqual([]);
});
