import path from "node:path";
import { type Download, expect, type Locator, test } from "@playwright/test";

const PDF_FIXTURE = path.resolve("tests/fixtures/korean-sample.pdf");

async function fillTestPasswords(dialog: Locator) {
  // Keep the throwaway value in the browser, out of Playwright action logs.
  await dialog.locator("form").evaluate((form) => {
    const password = crypto.randomUUID();
    for (const name of ["userPassword", "confirmUserPassword"]) {
      const input = form.querySelector<HTMLInputElement>(`input[name="${name}"]`);
      if (input?.type !== "password") throw new Error(`Missing password field: ${name}`);
      input.value = password;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
  });
}

for (const locale of ["ko", "en"] as const) {
  test(`shows missing password and encrypted PDF save notices in ${locale} (#1266)`, async ({
    page,
  }) => {
    const ko = locale === "ko";
    const downloads: Download[] = [];
    page.on("download", (download) => downloads.push(download));
    await page.goto("/");
    const viewer = page.locator("vellum-viewer");
    const setLocale = (language: "ko" | "en") =>
      viewer.evaluate((el, value) => el.setAttribute("locale", value), language);
    async function expectLiveTranslation(notice: Locator, text: { ko: string; en: string }) {
      await expect(notice).toHaveText(text[locale], { timeout: 15_000 });
      await expect(notice).toBeVisible();
      // Change the language of the existing notice without submitting again.
      for (const language of [ko ? "en" : "ko", locale] as const) {
        await setLocale(language);
        await expect(notice).toHaveText(text[language]);
        await expect(notice).toBeVisible();
      }
    }

    await setLocale(locale);
    await viewer.locator("#file-picker").setInputFiles(PDF_FIXTURE);
    await expect(viewer.locator(".text-layer").first()).toContainText("Vellum 한글", {
      timeout: 15_000,
    });

    const hub = viewer.locator("vellum-tools-hub");
    await hub.locator('button[data-action="toggle-tools-hub"]').click();
    await hub.locator('button[data-tool-tab="security"]').click();
    const dialog = hub.locator("vellum-encryption-dialog");
    const submit = dialog.getByRole("button", {
      name: ko ? "암호화 저장" : "Encrypt & Save",
      exact: true,
    });
    await submit.click();
    await expectLiveTranslation(dialog.getByRole("alert"), {
      ko: "비밀번호가 비어 있거나 너무 짧습니다.",
      en: "Password is too short or empty.",
    });

    // The dialog blocks empty submissions before the viewer's own validation.
    const reported = await dialog.evaluate((el) => {
      let code: string | undefined;
      document.addEventListener(
        "viewer-error",
        (event) => {
          const detail = (event as CustomEvent).detail;
          if (detail?.message) code = detail.code;
        },
        { once: true },
      );
      el.dispatchEvent(
        new CustomEvent("vellum-encrypt-save", { detail: {}, bubbles: true, composed: true }),
      );
      return code;
    });
    expect(reported).toBe("INVALID_PASSWORD");
    const error = hub.locator('.hub-status[role="alert"]');
    const status = hub.locator('.hub-status[role="status"]');
    await expectLiveTranslation(error, {
      ko: "PDF를 암호화하려면 사용자 또는 소유자 비밀번호를 입력하세요.",
      en: "Enter a user or owner password to encrypt.",
    });
    await expect(status).toHaveCount(0);
    expect(downloads).toHaveLength(0);

    await fillTestPasswords(dialog);
    await submit.click();
    await expectLiveTranslation(status, {
      ko: "암호화된 PDF를 저장했습니다.",
      en: "Encrypted PDF saved.",
    });
    await expect(error).toHaveCount(0);
    await expect(dialog.getByRole("alert")).toHaveCount(0);
    await expect.poll(() => downloads.length).toBe(1);
    expect(await downloads[0].failure()).toBeNull();
  });
}
