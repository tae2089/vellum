import { expect, type Page, test } from "@playwright/test";
import { encryptPdfBytes } from "../../../packages/core/dist/pdf-encryption.js";
import {
  getDocumentPermissionSummary,
  inspectPdfEncryption,
} from "../../../packages/core/dist/pdf-encryption-inspect.js";
import { pressFlatten } from "../../more-menu";
import { button } from "../edit-fixture";

function buildSearchablePdf(): Uint8Array {
  const stream = "BT /F1 18 Tf 40 200 Td (SECRET_WORD) Tj 0 -40 Td (KEEP_TEXT) Tj ET";
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 300] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offs = objs.map((body, i) => {
    const at = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return String(at).padStart(10, "0");
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  pdf += offs.map((at) => `${at} 00000 n \n`).join("");
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(pdf, "latin1"));
}

function makeOwnerProtectedPdf(): Uint8Array {
  return encryptPdfBytes(buildSearchablePdf(), {
    userPassword: "",
    ownerPassword: "owner-secret-password",
    algorithm: "aes-256",
    permissions: { print: false, copy: true, modify: true, annotate: false },
  }).bytes;
}

async function openAndRedactWithoutToolsHub(page: Page): Promise<void> {
  await page.goto("/");
  await page.locator("#file-picker").setInputFiles({
    name: "owner-protected.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(makeOwnerProtectedPdf()),
  });
  await expect(button(page, "Page 1")).toBeVisible();
  await button(page, "Search").click();
  await page.locator(".search-input").fill("SECRET_WORD");
  await page.locator(".search-input").press("Enter");
  await expect(page.getByText("1 / 1")).toBeVisible();
  await button(page, "Redact Matches").click();
  const confirm = page.getByRole("dialog").getByRole("button").last();
  if (await confirm.isVisible()) await confirm.click();
  await expect(button(page, "Redact Matches")).toBeDisabled({ timeout: 20_000 });
}

test("#4003 Save PDF -> Set new password lazy-loads encryption dialog with preserved restrictions", async ({
  page,
}) => {
  await openAndRedactWithoutToolsHub(page);
  const errors: string[] = [];
  await page.evaluate(() => {
    const viewer = document.querySelector("vellum-viewer");
    (window as unknown as { __veErrors: string[] }).__veErrors = [];
    viewer?.addEventListener("viewer-error", (e) => {
      const detail = (e as CustomEvent<{ message?: string }>).detail;
      (window as unknown as { __veErrors: string[] }).__veErrors.push(detail?.message ?? "");
    });
  });

  // Trigger Save PDF without ever opening Tools Hub.
  await button(page, "Save PDF").click();
  const notice = page.locator('[data-action="redaction-security-dialog"]');
  await expect(notice).toBeVisible();
  await notice.locator('[data-action="set-new-password"]').click();

  const encDialog = page.locator("vellum-encryption-dialog");
  await expect(encDialog).toBeVisible();
  const checks = encDialog.locator('input[type="checkbox"]');
  await expect(checks).toHaveCount(4);
  await expect(checks.nth(0)).not.toBeChecked(); // print: false
  await expect(checks.nth(1)).toBeChecked(); // copy: true
  await expect(checks.nth(2)).toBeChecked(); // modify: true
  await expect(checks.nth(3)).not.toBeChecked(); // annotate: false

  // Cancel keeps document open and performs no download.
  let downloaded = false;
  const onDl = () => {
    downloaded = true;
  };
  page.on("download", onDl);
  await encDialog.getByRole("button", { name: "Cancel" }).click();
  await expect(encDialog).toHaveCount(0);
  await expect(button(page, "Page 1")).toBeVisible();
  expect(downloaded).toBe(false);
  page.off("download", onDl);

  // Save again, enter new password, and verify saved PDF retains restrictions.
  const dlPromise = page.waitForEvent("download");
  await button(page, "Save PDF").click();
  await expect(notice).toBeVisible();
  await notice.locator('[data-action="set-new-password"]').click();
  await expect(encDialog).toBeVisible();
  await encDialog.locator('input[name="userPassword"]').fill("newpass123");
  await encDialog.locator('input[name="confirmUserPassword"]').fill("newpass123");
  await encDialog.locator('button[type="submit"]').click();

  const dl = await dlPromise;
  const path = await dl.path();
  if (!path) throw new Error("missing download path");
  const fs = await import("node:fs");
  const saved = new Uint8Array(fs.readFileSync(path));
  const info = inspectPdfEncryption(saved);
  expect(info?.algorithm).toBe("aes-256");
  expect(info?.permissions).toEqual({ print: false, copy: true, modify: true, annotate: false });
  const summary = getDocumentPermissionSummary(saved, "newpass123");
  expect(summary?.accessLevel).toBe("user");
  const seen = await page.evaluate(
    () => (window as unknown as { __veErrors: string[] }).__veErrors,
  );
  errors.push(...seen);
  expect(errors).toEqual([]);
});

test("#4003 Flatten PDF and Extract Page open encryption dialog without Tools Hub", async ({
  page,
}) => {
  await openAndRedactWithoutToolsHub(page);

  await pressFlatten(page);
  const notice = page.locator('[data-action="redaction-security-dialog"]');
  await expect(notice).toBeVisible();
  await notice.locator('[data-action="set-new-password"]').click();
  await expect(page.locator("vellum-encryption-dialog")).toBeVisible();
  await page.locator("vellum-encryption-dialog").getByRole("button", { name: "Cancel" }).click();

  // Open sidebar thumbnails and click Extract Page.
  const extractBtn = page.locator('[data-page-action="extract"]').first();
  if (!(await extractBtn.isVisible())) {
    await button(page, "Toggle Sidebar").click();
  }
  await expect(extractBtn).toBeVisible();
  await extractBtn.click();
  await expect(notice).toBeVisible();
  await notice.locator('[data-action="set-new-password"]').click();
  await expect(page.locator("vellum-encryption-dialog")).toBeVisible();
});

test("#4003 shows visible error dialog when encryption-dialog chunk fails to load", async ({
  page,
}) => {
  await page.route("**/encryption-dialog*", (route) => route.abort("failed"));
  await openAndRedactWithoutToolsHub(page);
  await page.evaluate(() => {
    const viewer = document.querySelector("vellum-viewer");
    (window as unknown as { __veErrors: string[] }).__veErrors = [];
    viewer?.addEventListener("viewer-error", (e) => {
      const detail = (e as CustomEvent<{ code?: string }>).detail;
      (window as unknown as { __veErrors: string[] }).__veErrors.push(detail?.code ?? "");
    });
  });

  await button(page, "Save PDF").click();
  const notice = page.locator('[data-action="redaction-security-dialog"]');
  await expect(notice).toBeVisible();
  await notice.locator('[data-action="set-new-password"]').click();

  const errDialog = page.locator('[data-action="redaction-security-error-dialog"]');
  await expect(errDialog).toBeVisible();
  await expect(errDialog).toHaveAttribute("role", "alertdialog");
  await errDialog.locator('[data-action="close-error"]').click();
  await expect(errDialog).toHaveCount(0);

  const seen = await page.evaluate(
    () => (window as unknown as { __veErrors: string[] }).__veErrors,
  );
  expect(seen).toContain("WASM_LOAD_FAILED");
});

test("#4004 extracting a page from a password-free restricted PDF prompts before creating an unprotected file", async ({
  page,
}) => {
  await page.goto("/");
  await page.locator("#file-picker").setInputFiles({
    name: "owner-protected-no-redact.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(makeOwnerProtectedPdf()),
  });
  await expect(button(page, "Page 1")).toBeVisible();

  const extractBtn = page.locator('[data-page-action="extract"]').first();
  if (!(await extractBtn.isVisible())) {
    await button(page, "Toggle Sidebar").click();
  }
  await expect(extractBtn).toBeVisible();

  const dlPromise = page.waitForEvent("download");
  await extractBtn.click();
  const notice = page.locator('[data-action="redaction-security-dialog"]');
  await expect(notice).toBeVisible();
  await notice.locator('[data-action="set-new-password"]').click();

  const encDialog = page.locator("vellum-encryption-dialog");
  await expect(encDialog).toBeVisible();
  await encDialog.locator('input[name="userPassword"]').fill("extractpass123");
  await encDialog.locator('input[name="confirmUserPassword"]').fill("extractpass123");
  await encDialog.locator('button[type="submit"]').click();

  const dl = await dlPromise;
  const path = await dl.path();
  if (!path) throw new Error("missing download path");
  const fs = await import("node:fs");
  const extracted = new Uint8Array(fs.readFileSync(path));
  const info = inspectPdfEncryption(extracted);
  expect(info?.algorithm).toBe("aes-256");
  expect(info?.permissions).toEqual({ print: false, copy: true, modify: true, annotate: false });
  expect(getDocumentPermissionSummary(extracted, "extractpass123")?.accessLevel).toBe("user");
});
