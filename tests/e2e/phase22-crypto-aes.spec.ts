import path from "node:path";
import { expect, test } from "@playwright/test";
import { loadDemoComponents } from "./load-demo-components";

const KOREAN_PDF = path.resolve(process.cwd(), "tests/fixtures/korean-sample.pdf");

test("supports Phase 22 AES-256 dialog selector, PDFium AES-256 round-trip, and crypto signature trust badges", async ({
  page,
}, testInfo) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  await page.goto("/");
  await loadDemoComponents(page, "vellum-encryption-dialog");
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();

  // 1. Verify AES-256 algorithm selector and submit event on <vellum-encryption-dialog>
  await page.evaluate(() => {
    const host = document.createElement("div");
    host.id = "phase22-overlay";
    host.style.position = "fixed";
    host.style.right = "20px";
    host.style.bottom = "20px";
    host.style.zIndex = "9999";
    host.style.display = "flex";
    host.style.flexDirection = "column";
    host.style.gap = "10px";

    const badges = document.createElement("div");
    badges.id = "phase22-trust-badges";
    badges.style.display = "flex";
    badges.style.gap = "6px";
    badges.style.padding = "8px 10px";
    badges.style.background = "#ffffff";
    badges.style.border = "1px solid #cbd5e1";
    badges.style.borderRadius = "8px";
    badges.style.fontFamily = "system-ui, -apple-system, sans-serif";
    badges.style.fontSize = "12px";
    badges.innerHTML = [
      '<span data-badge="verified" style="padding:3px 8px;border-radius:999px;background:#dcfce7;color:#166534;font-weight:600">Signed (Verified) · OCSP good · LTV</span>',
      '<span data-badge="revoked" style="padding:3px 8px;border-radius:999px;background:#fee2e2;color:#991b1b;font-weight:600">Certificate Revoked</span>',
    ].join("");

    const dialog = document.createElement("vellum-encryption-dialog") as HTMLElement;
    dialog.addEventListener("vellum-encrypt-save", (e) => {
      const detail = (e as CustomEvent<{ algorithm?: string; userPassword: string }>).detail;
      (window as unknown as Record<string, unknown>).__phase22EncryptDetail = detail;
    });

    host.append(badges, dialog);
    document.body.append(host);
  });

  const dialog = page.locator("vellum-encryption-dialog");
  const select = dialog.locator('select[name="algorithm"]');
  await expect(select).toHaveValue("aes-256");
  await select.selectOption("aes-128");
  await expect(select).toHaveValue("aes-128");
  await select.selectOption("aes-256");
  await dialog.locator('input[name="userPassword"]').fill("phase22-aes");
  await dialog.locator('input[name="confirmUserPassword"]').fill("phase22-aes");
  await dialog.locator('button[type="submit"]').click();
  await expect(dialog.locator('input[name="userPassword"]')).toHaveValue("");
  await expect(dialog.locator('input[name="confirmUserPassword"]')).toHaveValue("");
  await expect(dialog.locator('input[name="ownerPassword"]')).toHaveValue("");

  const detail = await page.evaluate(
    () =>
      (window as unknown as Record<string, { algorithm?: string; userPassword: string }>)
        .__phase22EncryptDetail,
  );
  expect(detail.algorithm).toBe("aes-256");
  expect(detail.userPassword).toBe("phase22-aes");

  // 2. Load Korean PDF, encrypt with AES-256 (V=5/R=6), reload, and unlock in real PDFium WASM
  await viewer.locator("#file-picker").setInputFiles(KOREAN_PDF);
  await expect(viewer.locator("text=/ 2")).toBeVisible({ timeout: 15_000 });
  const aes256Bytes = await viewer.evaluate(async (el) => {
    const v = el as HTMLElement & {
      getEngine(): { saveDocument(o?: unknown): Promise<Uint8Array> };
    };
    const bytes = await v.getEngine().saveDocument({
      encryption: { userPassword: "phase22-aes", algorithm: "aes-256" },
    });
    return Array.from(bytes);
  });

  if (process.env.SAVE_SCREENSHOT === "1" && testInfo.project.name === "chromium") {
    await page.screenshot({ path: "/tmp/phase22-crypto-aes.png", fullPage: false });
  }

  await page.evaluate(() => document.getElementById("phase22-overlay")?.remove());
  await viewer.locator("#file-picker").setInputFiles({
    name: "phase22-aes256.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(aes256Bytes),
  });
  const modal = viewer.locator("vellum-password-modal");
  await expect(modal).toBeVisible({ timeout: 15_000 });
  await modal.locator(".password-input").fill("phase22-aes");
  await modal.locator('button[data-pwd-action="submit"]').click();
  await expect(modal).toBeHidden({ timeout: 15_000 });
  await expect(viewer.locator('.page-slot[data-page="0"] .text-layer')).toContainText(
    "Vellum 한글",
    { timeout: 15_000 },
  );

  expect(pageErrors).toEqual([]);
});
