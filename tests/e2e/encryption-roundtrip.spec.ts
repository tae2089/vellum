import path from "node:path";
import { expect, test } from "@playwright/test";
import { replaceDocument } from "./replace-document";

const KOREAN_PDF = path.resolve(process.cwd(), "tests/fixtures/korean-sample.pdf");
const ENCRYPTED_PDF = path.resolve(process.cwd(), "tests/fixtures/encrypted-sample.pdf");

test("encrypts PDF via real PDFium WASM, rejects wrong password, and unlocks with exact pages/text (#241, #242)", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();
  const modal = viewer.locator("vellum-password-modal");
  const input = modal.locator(".password-input");
  const submit = modal.locator('button[data-pwd-action="submit"]');

  // 1. Encrypt normal Korean PDF and reload
  await viewer.locator("#file-picker").setInputFiles(KOREAN_PDF);
  await expect(viewer.locator("text=/ 2")).toBeVisible({ timeout: 15_000 });
  await expect(viewer.locator('.page-slot[data-page="0"] .text-layer')).toContainText(
    "Vellum 한글",
    { timeout: 15_000 },
  );

  const encryptedBytes = await viewer.evaluate(async (el) => {
    const v = el as HTMLElement & {
      getEngine(): { saveDocument(opts?: unknown): Promise<Uint8Array> };
    };
    const bytes = await v.getEngine().saveDocument({ encryption: { userPassword: "pw-2026" } });
    return Array.from(bytes);
  });

  await viewer.locator("#file-picker").setInputFiles({
    name: "reopened.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(encryptedBytes),
  });
  await expect(modal).toBeVisible({ timeout: 15_000 });
  await input.fill("wrong-pw");
  await submit.click();
  await expect(modal.locator(".password-error")).toContainText("Incorrect password", {
    timeout: 10_000,
  });
  await input.fill("pw-2026");
  await submit.click();
  await expect(modal).toBeHidden({ timeout: 15_000 });
  await expect(viewer.locator("text=/ 2")).toBeVisible({ timeout: 15_000 });
  await expect(viewer.locator('.page-slot[data-page="0"] .text-layer')).toContainText(
    "Vellum 한글",
    { timeout: 15_000 },
  );

  // 2. Re-encrypt an already-encrypted PDF with a new password (#242)
  await viewer.locator("#file-picker").setInputFiles(ENCRYPTED_PDF);
  await expect(modal).toBeVisible({ timeout: 15_000 });
  await input.fill("vellum123");
  await submit.click();
  await expect(modal).toBeHidden({ timeout: 15_000 });
  await expect(viewer.locator("text=/ 2")).toBeVisible({ timeout: 15_000 });

  const reencryptedBytes = await viewer.evaluate(async (el) => {
    const v = el as HTMLElement & {
      getEngine(): { saveDocument(opts?: unknown): Promise<Uint8Array> };
    };
    const bytes = await v.getEngine().saveDocument({ encryption: { userPassword: "new-pw-99" } });
    return Array.from(bytes);
  });

  await viewer.locator("#file-picker").setInputFiles({
    name: "reencrypted.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(reencryptedBytes),
  });
  await expect(modal).toBeVisible({ timeout: 15_000 });
  // Old password must fail.
  await input.fill("vellum123");
  await submit.click();
  await expect(modal.locator(".password-error")).toContainText("Incorrect password", {
    timeout: 10_000,
  });
  // New password unlocks with full page count and Korean text.
  await input.fill("new-pw-99");
  await submit.click();
  await expect(modal).toBeHidden({ timeout: 15_000 });
  await expect(viewer.locator("text=/ 2")).toBeVisible({ timeout: 15_000 });
  await expect(viewer.locator('.page-slot[data-page="0"] .text-layer')).toContainText(
    "Vellum 한글",
    { timeout: 15_000 },
  );

  // 3. Encrypt normal Korean PDF with AES-128 (V=4/R=4) and AES-256 (V=5/R=6) and verify real PDFium decrypts both (#255)
  for (const [algorithm, pwd] of [
    ["aes-128", "aes128-pw"],
    ["aes-256", "aes256-pw"],
  ] as const) {
    await replaceDocument(viewer, KOREAN_PDF);
    await expect(viewer.locator("text=/ 2")).toBeVisible({ timeout: 15_000 });
    const aesBytes = await viewer.evaluate(
      async (el, opts) => {
        const v = el as HTMLElement & {
          getEngine(): { saveDocument(o?: unknown): Promise<Uint8Array> };
        };
        const bytes = await v.getEngine().saveDocument({ encryption: opts });
        return Array.from(bytes);
      },
      { userPassword: pwd, algorithm },
    );

    await viewer.locator("#file-picker").setInputFiles({
      name: `${algorithm}.pdf`,
      mimeType: "application/pdf",
      buffer: Buffer.from(aesBytes),
    });
    await expect(modal).toBeVisible({ timeout: 15_000 });
    await input.fill("wrong-aes-pw");
    await submit.click();
    await expect(modal.locator(".password-error")).toContainText("Incorrect password", {
      timeout: 10_000,
    });
    await input.fill(pwd);
    await submit.click();
    await expect(modal).toBeHidden({ timeout: 15_000 });
    await expect(viewer.locator("text=/ 2")).toBeVisible({ timeout: 15_000 });
    await expect(viewer.locator('.page-slot[data-page="0"] .text-layer')).toContainText(
      "Vellum 한글",
      { timeout: 15_000 },
    );
  }

  expect(pageErrors).toEqual([]);
});
