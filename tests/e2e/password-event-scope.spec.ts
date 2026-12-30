import { expect, type Locator, type Page, test } from "@playwright/test";
import { enMessages } from "../../packages/core/src/i18n.js";
import type { VellumEncryptionDialogElement } from "../../packages/ui/src/components/encryption-dialog.js";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { openTool } from "../more-menu";
import { mountHwpEditor } from "./hwp-editor";
import { loadDemoComponents } from "./load-demo-components";
import { buildVersionPdf } from "./range-version-fixture";
import { replaceDocument } from "./replace-document";

async function observeAncestors(page: Page) {
  await expect(page.locator("vellum-viewer")).toBeAttached();
  return page.evaluateHandle(() => {
    const viewer = document.querySelector("vellum-viewer");
    if (!viewer) throw new Error("Missing demo viewer");
    const counts = { capture: 0, bubble: 0, details: 0, pdfPasswords: 0 };
    for (const target of [window, document, document.body, viewer]) {
      for (const capture of [true, false]) {
        for (const type of ["password-submit", "vellum-encrypt-save", "hwp-export"]) {
          target.addEventListener(
            type,
            (event: Event) => {
              counts[capture ? "capture" : "bubble"]++;
              if ((event as CustomEvent).detail !== null) counts.details++;
            },
            capture,
          );
        }
        target.addEventListener(
          "hwp-export-pdf",
          (event: Event) => {
            if ((event as CustomEvent).detail?.password !== undefined) counts.pdfPasswords++;
          },
          capture,
        );
      }
    }
    return counts;
  });
}

async function prepareEncryption(dialog: Locator) {
  await expect(dialog.locator("form")).toBeVisible();
  return dialog.evaluateHandle((element) => {
    const viewer = document.querySelector("vellum-viewer") as VellumViewerElement;
    const dialog = element as VellumEncryptionDialogElement;
    const user = crypto.randomUUID();
    const owner = crypto.randomUUID();
    const inputs = Array.from(
      dialog.shadowRoot?.querySelectorAll<HTMLInputElement>('input[type="password"]') ?? [],
    );
    if (inputs.length !== 3) throw new Error("Missing masked inputs");
    for (const input of inputs) {
      input.value = input.name === "ownerPassword" ? owner : user;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    const result = { requests: 0, valid: false, cleared: false, local: false, saves: 0 };
    let submitted: CustomEvent | undefined;
    let saved: File | undefined;
    dialog.addEventListener("vellum-encrypt-save", (event) => {
      submitted = event as CustomEvent;
      result.requests++;
      result.local = !event.bubbles && !event.composed && event.currentTarget === dialog;
      result.valid =
        submitted.detail?.userPassword === user && submitted.detail.ownerPassword === owner;
      result.cleared =
        inputs.every((input) => !input.value) &&
        !dialog.userPassword &&
        !dialog.ownerPassword &&
        !dialog.confirmUserPassword;
    });
    viewer.addEventListener("vellum-pdf-save", (event) => {
      result.saves++;
      saved = new File([(event as CustomEvent).detail.bytes], "reopened.pdf", {
        type: "application/pdf",
      });
    });
    return {
      report: () => ({ ...result, released: submitted?.detail === null }),
      async reopen() {
        if (!saved) throw new Error("No saved document");
        viewer.clearDocument();
        await viewer.loadDocument(saved);
        saved = undefined;
      },
      prepareUnlock() {
        const modal = viewer.shadowRoot?.querySelector("vellum-password-modal");
        const field = modal?.shadowRoot?.querySelector<HTMLInputElement>('input[type="password"]');
        if (!modal || !field) throw new Error("Missing password modal");
        const state = { requests: 0, valid: false, cleared: false, local: false };
        let unlocked: CustomEvent | undefined;
        modal.addEventListener("password-submit", (event) => {
          unlocked = event as CustomEvent;
          state.requests++;
          state.valid = unlocked.detail?.password === user;
          state.local = !event.bubbles && !event.composed && event.currentTarget === modal;
          state.cleared = !field.value;
        });
        field.value = user;
        field.dispatchEvent(new Event("input", { bubbles: true }));
        return { report: () => ({ ...state, released: unlocked?.detail === null }) };
      },
    };
  });
}

const localSubmission = { requests: 1, valid: true, local: true, cleared: true, released: true };
const noDetails = { bubble: 0, details: 0, pdfPasswords: 0 };

test("cancel and disconnect clear native password inputs before another render (#1386)", async ({
  page,
}) => {
  const editor = await mountHwpEditor(page, "en");
  await loadDemoComponents(page, "vellum-password-modal");
  const result = await editor.evaluate(async (element, messages) => {
    const modal = document.createElement("vellum-password-modal");
    modal.messages = messages;
    document.body.append(modal);
    await modal.updateComplete;
    function fill(host: Element) {
      const input = host.shadowRoot?.querySelector<HTMLInputElement>('input[type="password"]');
      if (!input) throw new Error("Missing password input");
      input.value = crypto.randomUUID();
      input.dispatchEvent(new Event("input", { bubbles: true }));
      return input;
    }
    const field = fill(modal);
    modal.shadowRoot?.querySelector<HTMLButtonElement>('[data-pwd-action="cancel"]')?.click();
    const cancelled = !field.value;
    fill(modal);
    modal.remove();
    const editorField = fill(element);
    element.remove();
    return { cancelled, modalCleared: !field.value, editorCleared: !editorField.value };
  }, enMessages.ui);
  expect(result).toEqual({ cancelled: true, modalCleared: true, editorCleared: true });
});

test("the viewer saves and reopens a generated PDF without forwarding form events (#1386)", async ({
  page,
}) => {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  const outside = await observeAncestors(page);
  await replaceDocument(viewer, {
    name: "project.pdf",
    mimeType: "application/pdf",
    buffer: buildVersionPdf("A"),
  });
  const hub = viewer.locator("vellum-tools-hub");
  await openTool(viewer, "security");
  const dialog = hub.locator("vellum-encryption-dialog");
  const encryption = await prepareEncryption(dialog);
  await dialog.locator('button[type="submit"]').click();
  await expect
    .poll(() => encryption.evaluate(({ report }) => report()), { timeout: 15000 })
    .toEqual({ ...localSubmission, saves: 1 });
  await hub.locator('[data-action="close-tools-hub"]').click();
  await encryption.evaluate(({ reopen }) => reopen());
  const modal = viewer.locator("vellum-password-modal");
  await expect(modal.locator('input[type="password"]')).toBeVisible();
  const unlock = await encryption.evaluateHandle(({ prepareUnlock }) => prepareUnlock());
  await modal.locator('[data-pwd-action="submit"]').click();
  await expect(modal).toBeHidden();
  await expect
    .poll(() =>
      viewer.evaluate((el) => {
        const text = el.shadowRoot?.querySelector(
          '.page-slot[data-page="0"] .text-layer',
        )?.textContent;
        return text?.includes("Edition A") === true;
      }),
    )
    .toBe(true);
  expect(await unlock.evaluate(({ report }) => report())).toEqual(localSubmission);
  expect(await outside.jsonValue()).toEqual({ ...noDetails, capture: 0 });
});

test("standalone encryption delivers details only to the dialog during submission (#1386)", async ({
  page,
}) => {
  await page.goto("/");
  await loadDemoComponents(page, "vellum-encryption-dialog");
  await page.evaluate(() =>
    document.body.prepend(document.createElement("vellum-encryption-dialog")),
  );
  const outside = await observeAncestors(page);
  const dialog = page.locator("body > vellum-encryption-dialog");
  const encryption = await prepareEncryption(dialog);
  await dialog.locator('button[type="submit"]').click();
  expect(await encryption.evaluate(({ report }) => report())).toEqual({
    ...localSubmission,
    saves: 0,
  });
  // Light DOM ancestors can see the event type in capture, but never the detail.
  expect(await outside.jsonValue()).toMatchObject(noDetails);
});

test("every HWP export clears the input and the next export starts empty, including PDF (#1386)", async ({
  page,
}) => {
  const editor = await mountHwpEditor(page, "en");
  const outside = await observeAncestors(page);
  for (const format of ["hwp", "hwpx", "hml", "pdf"] as const) {
    const name = format === "pdf" ? "Convert to PDF" : `Export ${format.toUpperCase()}`;
    const button = editor.getByRole("button", { name, exact: true });
    const result = await button.evaluate((button, format) => {
      const root = button.getRootNode() as ShadowRoot;
      const input = root.querySelector<HTMLInputElement>('input[type="password"]');
      const confirm = root.querySelector<HTMLInputElement>('input[name="confirmExportPassword"]');
      const next = Array.from(root.querySelectorAll("button")).find(
        (item) => item.textContent?.trim() === "Export HWP",
      );
      if (!input || !confirm || !next) throw new Error("Missing HWP export controls");
      const value = crypto.randomUUID();
      const pdf = format === "pdf";
      const state = { direct: 0, valid: false, cleared: false, nextEmpty: false };
      let first: CustomEvent | undefined;
      const firstExport = new AbortController();
      root.host.addEventListener(
        pdf ? "hwp-export-pdf" : "hwp-export",
        (event) => {
          first = event as CustomEvent;
          state.direct++;
          state.cleared = !input.value && !confirm.value;
          const detail = first.detail;
          state.valid = pdf
            ? detail?.hasUnappliedChanges === false && !("password" in detail)
            : !event.bubbles &&
              !event.composed &&
              detail?.format === format &&
              detail.password === value;
        },
        { once: true, signal: firstExport.signal },
      );
      for (const field of [input, confirm]) {
        field.value = value;
        field.dispatchEvent(new Event("input", { bubbles: true }));
      }
      (button as HTMLButtonElement).click();
      // HML cannot be encrypted, so a password stops its export instead of being dropped silently.
      const refused = format === "hml" && state.direct === 0;
      firstExport.abort();
      if (refused) state.cleared = !input.value && !confirm.value;
      // Submit again in the very same task, before a Lit render can reset the DOM.
      root.host.addEventListener(
        "hwp-export",
        (event) => {
          const detail = (event as CustomEvent).detail;
          state.nextEmpty = detail?.format === "hwp" && detail.password === undefined;
        },
        { once: true },
      );
      next.click();
      return { ...state, refused, released: pdf || refused || first?.detail === null };
    }, format);
    expect(result).toEqual({
      direct: format === "hml" ? 0 : 1,
      valid: format !== "hml",
      refused: format === "hml",
      cleared: true,
      nextEmpty: true,
      released: true,
    });
  }
  expect(await outside.jsonValue()).toMatchObject(noDetails);
});
