import path from "node:path";
import { type Download, expect, type Locator, type Page, test } from "@playwright/test";
import { getMessages } from "../../packages/core/src/i18n.js";
import type { VellumEncryptionDialogElement } from "../../packages/ui/src/components/encryption-dialog.js";
import { loadDemoComponents } from "./load-demo-components";
import { replaceDocument } from "./replace-document";

type Locale = "ko" | "en";
const pdf = path.resolve("tests/fixtures/korean-sample.pdf");

async function observeSaves(page: Page, dialog: Locator) {
  const downloads: Download[] = [];
  page.on("download", (download) => downloads.push(download));
  const counts = await dialog.evaluateHandle((el) => {
    const events = { requested: 0, saved: 0, outside: 0 };
    // Count requests even after the hub replaces its dialog on tab changes.
    const root = el.getRootNode();
    const target = root instanceof ShadowRoot ? root : el;
    target.addEventListener("vellum-encrypt-save", () => events.requested++, true);
    document.addEventListener("vellum-encrypt-save", () => events.outside++);
    document.addEventListener("vellum-pdf-save", () => events.saved++);
    return events;
  });
  return async (expected: 0 | 1) => {
    await expect
      .poll(() => counts.jsonValue())
      .toEqual({ requested: expected, saved: expected, outside: 0 });
    await expect.poll(() => downloads.length).toBe(expected);
    if (expected === 1) {
      expect(await downloads[0].failure()).toBeNull();
      expect(downloads).toHaveLength(1);
      expect(await counts.jsonValue()).toEqual({ requested: 1, saved: 1, outside: 0 });
    }
  };
}

function encryptionForm(dialog: Locator, locale: Locale) {
  const ui = getMessages(locale).ui;
  const form = dialog.locator("form");
  const algorithm = form.locator('select[name="algorithm"]');
  const user = form.locator('input[name="userPassword"]');
  const confirmation = form.locator('input[name="confirmUserPassword"]');
  const owner = form.locator('input[name="ownerPassword"]');
  const cancel = form.locator('button[type="button"]');
  const submit = form.locator('button[type="submit"]');
  const alert = form.getByRole("alert");
  const permissions = [ui.allowPrint, ui.allowCopy, ui.allowModify, ui.allowAnnotate].map((name) =>
    form.getByRole("checkbox", { name, exact: true }),
  );

  async function expectFresh() {
    await expect(user).toBeFocused();
    await expect(dialog.getByRole("dialog")).toHaveAccessibleName(ui.encryptTitle);
    await expect(dialog.getByRole("dialog")).toHaveAccessibleDescription(ui.a11yDialogEscapeHint);
    await expect(form).toHaveAccessibleName(ui.encryptFormLabel);
    await expect(user).toHaveAccessibleName(ui.userPasswordLabel);
    await expect(confirmation).toHaveAccessibleName(ui.confirmPasswordLabel);
    await expect(owner).toHaveAccessibleName(ui.ownerPasswordLabel);
    await expect(cancel).toHaveAccessibleName(ui.cancel);
    await expect(submit).toHaveAccessibleName(ui.encryptSave);
    await expect(alert).toHaveCount(0);
    await expect(form.locator('[aria-invalid="true"]')).toHaveCount(0);
    const empty = await form.evaluate((el) => {
      const fields = Array.from(el.querySelectorAll<HTMLInputElement>('input[type="password"]'));
      return fields.length === 3 && fields.every((field) => !field.value);
    });
    expect(empty).toBe(true);
  }

  async function enterSyntheticValues(mismatch = false) {
    // Generate all values inside the browser. Never return them to Playwright or its logs.
    await form.evaluate((el, mismatch) => {
      const value = crypto.randomUUID();
      for (const name of ["userPassword", "confirmUserPassword", "ownerPassword"]) {
        const field = el.querySelector<HTMLInputElement>(`input[name="${name}"]`);
        if (field?.type !== "password") throw new Error("Missing masked input");
        const distinct = name === "ownerPassword" || (name === "confirmUserPassword" && mismatch);
        field.value = distinct ? crypto.randomUUID() : value;
        field.dispatchEvent(new Event("input", { bubbles: true }));
      }
    }, mismatch);
  }

  async function expectError(field: Locator, message: string) {
    await expect(alert).toHaveText(message);
    await expect(alert).toBeVisible();
    await expect(field).toBeFocused();
    await expect(field).toHaveAttribute("aria-invalid", "true");
    await expect(field).toHaveAttribute("aria-describedby", /\S/);
    await expect(field).toHaveAccessibleDescription(message);
    const id = await alert.getAttribute("id");
    expect(id).toBeTruthy();
    expect((await field.getAttribute("aria-describedby"))?.split(/\s+/)).toContain(id);
    await expect(form.locator('[aria-invalid="true"]')).toHaveCount(1);
  }

  async function checkTabOrder(page: Page) {
    const ordered = [user, confirmation, owner, ...permissions, cancel, submit, algorithm];
    for (const direction of [1, -1]) {
      for (let step = 1; step <= ordered.length; step++) {
        await page.keyboard.press(direction === 1 ? "Tab" : "Shift+Tab");
        await expect(ordered[(ordered.length + direction * step) % ordered.length]).toBeFocused();
      }
    }
  }

  return {
    form,
    user,
    confirmation,
    cancel,
    expectFresh,
    expectError,
    enterSyntheticValues,
    checkTabOrder,
  };
}

async function openSecurity(page: Page, locale: Locale) {
  const ui = getMessages(locale).ui;
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await viewer.evaluate((el, language) => el.setAttribute("locale", language), locale);
  await replaceDocument(viewer, pdf);
  await expect(viewer.locator(".text-layer").first()).toContainText("Vellum 한글 PDF");
  const hub = viewer.locator("vellum-tools-hub");
  const toggle = hub.getByRole("button", { name: ui.toolsHub, exact: true });
  const security = hub.getByRole("tab", { name: ui.toolSecurity, exact: true });
  const dialog = encryptionForm(hub.locator("vellum-encryption-dialog"), locale);
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await security.focus();
  await page.keyboard.press("Enter");
  await expect(security).toHaveAttribute("aria-selected", "true");
  await dialog.expectFresh();
  const expectSaves = await observeSaves(page, hub.locator("vellum-encryption-dialog"));
  return { ...dialog, expectSaves, security, hub, toggle };
}

for (const locale of ["ko", "en"] as const) {
  test(`encryption cycles through all controls and restores focus after Cancel and Escape in ${locale} (#1231)`, async ({
    page,
  }) => {
    const dialog = await openSecurity(page, locale);
    await dialog.checkTabOrder(page);
    await dialog.enterSyntheticValues();
    // From the opening field, go back through Algorithm and Save to Cancel.
    for (let i = 0; i < 3; i++) await page.keyboard.press("Shift+Tab");
    await expect(dialog.cancel).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(dialog.form).toBeHidden();
    await expect(dialog.security).toBeFocused();
    await dialog.expectSaves(0);

    await page.keyboard.press("Enter");
    await dialog.expectFresh();
    await dialog.enterSyntheticValues();
    await page.keyboard.press("Escape");
    await expect(dialog.form).toBeHidden();
    await expect(dialog.security).toBeFocused();
    await dialog.expectSaves(0);
    await page.keyboard.press("Enter");
    await dialog.expectFresh();
  });

  test(`encryption links each validation alert to its field and Enter saves exactly once in ${locale} (#1231)`, async ({
    page,
  }) => {
    const ui = getMessages(locale).ui;
    const dialog = await openSecurity(page, locale);
    await page.keyboard.press("Enter");
    await dialog.expectError(dialog.user, ui.passwordTooShortError);
    await dialog.expectSaves(0);
    await dialog.enterSyntheticValues(true);
    await page.keyboard.press("Enter");
    await dialog.expectError(dialog.confirmation, ui.passwordMismatchError);
    await dialog.expectSaves(0);

    await dialog.enterSyntheticValues();
    await page.keyboard.press("Enter");
    await expect(dialog.hub.locator('.hub-status[role="status"]')).toHaveText(
      ui.encryptSaveSuccess,
      {
        timeout: 15_000,
      },
    );
    await expect(dialog.hub.getByRole("alert")).toHaveCount(0);
    await dialog.expectSaves(1);
  });
}

test("composing and repeated keys do not dismiss or resubmit the encryption form (#1231)", async ({
  page,
}) => {
  const dialog = await openSecurity(page, "ko");
  const keys = await dialog.user.evaluate((field) => {
    const escaped: string[] = [];
    const record = (event: KeyboardEvent) => escaped.push(event.key);
    window.addEventListener("keydown", record);
    try {
      const press = (key: string, options: KeyboardEventInit) =>
        field.dispatchEvent(
          new KeyboardEvent("keydown", {
            key,
            ...options,
            bubbles: true,
            cancelable: true,
            composed: true,
          }),
        );
      const composing = press("Escape", { isComposing: true });
      const repeated = press("Enter", { repeat: true });
      return { escaped, composing, repeated };
    } finally {
      window.removeEventListener("keydown", record);
    }
  });
  expect(keys).toEqual({ escaped: [], composing: true, repeated: false });
  await dialog.expectFresh();
  await dialog.enterSyntheticValues();
  await page.keyboard.down("Enter");
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await dialog.expectSaves(1);
  await expect(dialog.hub.getByRole("alert")).toHaveCount(0);
});

test("reopening the hub on Security returns focus to the hub toggle on Escape (#1231)", async ({
  page,
}) => {
  const dialog = await openSecurity(page, "en");
  await dialog.enterSyntheticValues();
  await dialog.hub.locator('[data-tool-tab="layers"]').click();
  await expect(dialog.form).toBeHidden();
  await dialog.security.focus();
  await page.keyboard.press("Enter");
  await dialog.expectFresh();
  await dialog.enterSyntheticValues();
  await dialog.hub.locator('[data-action="close-tools-hub"]').click();
  await expect(dialog.toggle).toHaveAttribute("aria-expanded", "false");
  await dialog.toggle.focus();
  await page.keyboard.press("Enter");
  await expect(dialog.security).toHaveAttribute("aria-selected", "true");
  await dialog.expectFresh();
  await page.keyboard.press("Escape");
  await expect(dialog.form).toBeHidden();
  await expect(dialog.toggle).toHaveAttribute("aria-expanded", "false");
  await expect(dialog.toggle).toBeFocused();
  await dialog.expectSaves(0);
});

test("a standalone encryption form returns focus to its external opener on Escape (#1231)", async ({
  page,
}) => {
  await page.goto("/");
  await loadDemoComponents(page, "vellum-encryption-dialog");
  await page.evaluate(() => {
    const opener = document.createElement("button");
    opener.id = "open-encryption";
    opener.textContent = "Open encryption options";
    const dialog = document.createElement(
      "vellum-encryption-dialog",
    ) as VellumEncryptionDialogElement;
    dialog.open = false;
    opener.addEventListener("click", () => {
      dialog.open = true;
    });
    document.body.prepend(opener, dialog);
  });
  const opener = page.locator("#open-encryption");
  const element = page.locator("body > vellum-encryption-dialog");
  const expectSaves = await observeSaves(page, element);
  const dialog = encryptionForm(element, "en");
  await expect(element).toHaveJSProperty("open", false);
  await opener.focus();
  await page.keyboard.press("Enter");
  await expect(element).toHaveJSProperty("open", true);
  await dialog.expectFresh();
  await dialog.enterSyntheticValues();
  await page.keyboard.press("Escape");
  await expect(element).toHaveJSProperty("open", false);
  await expect(dialog.form).toBeHidden();
  await expect(opener).toBeFocused();
  await page.keyboard.press("Enter");
  await dialog.expectFresh();
  await expectSaves(0);
});
