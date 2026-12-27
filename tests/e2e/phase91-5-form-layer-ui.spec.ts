import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import type { FormField } from "../../packages/core/src/types.js";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { replaceDocument } from "./replace-document";

const ACROFORM_PDF = fs.readFileSync(path.resolve("tests/fixtures/acroform-sample.pdf"));

test("#1379 rotates form inputs and selects at 90/180/270 deg with full field width and working Korean input", async ({
  page,
}) => {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await replaceDocument(viewer, {
    name: "acroform-sample.pdf",
    buffer: ACROFORM_PDF,
    mimeType: "application/pdf",
  });

  const textInput = viewer.locator('input.form-field-input[type="text"]').first();
  await expect(textInput).toBeVisible();
  const baseDims = await textInput.evaluate((el) => {
    const input = el as HTMLInputElement;
    const rect = input.getBoundingClientRect();
    return {
      offsetW: input.offsetWidth,
      offsetH: input.offsetHeight,
      rectW: rect.width,
      rectH: rect.height,
    };
  });
  expect(baseDims.offsetW).toBeGreaterThan(150);

  const rotateBtn = viewer.getByRole("button", { name: "Rotate", exact: true });
  const moveLineStart = process.platform === "darwin" ? "Meta+ArrowLeft" : "Home";

  for (const deg of [90, 180, 270] as const) {
    await rotateBtn.click();
    const layer = viewer.locator(".form-layer").first();
    await expect(layer).toHaveAttribute("data-rotation", String(deg));

    // Layout box keeps its full unrotated width inside the rotated container (never 28px!).
    const dims = await textInput.evaluate((el) => {
      const input = el as HTMLInputElement;
      const rect = input.getBoundingClientRect();
      return { offsetW: input.offsetWidth, rectW: rect.width, rectH: rect.height };
    });
    expect(Math.abs(dims.offsetW - baseDims.offsetW)).toBeLessThanOrEqual(2);
    if (deg === 90 || deg === 270) {
      expect(Math.abs(dims.rectH - baseDims.rectW)).toBeLessThanOrEqual(2);
      expect(Math.abs(dims.rectW - baseDims.rectH)).toBeLessThanOrEqual(2);
    } else {
      expect(Math.abs(dims.rectW - baseDims.rectW)).toBeLessThanOrEqual(2);
      expect(Math.abs(dims.rectH - baseDims.rectH)).toBeLessThanOrEqual(2);
    }

    // Clicking and typing Korean text works cleanly at every rotation.
    await textInput.fill("홍길동 신청서");
    await expect(textInput).toHaveValue("홍길동 신청서");

    // Verify cursor movement with keyboard keys.
    await textInput.focus();
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    expect(await textInput.evaluate((el) => (el as HTMLInputElement).selectionStart)).toBe(5);
    await page.keyboard.press("ArrowRight");
    expect(await textInput.evaluate((el) => (el as HTMLInputElement).selectionStart)).toBe(6);
    await page.keyboard.press(moveLineStart);
    expect(await textInput.evaluate((el) => (el as HTMLInputElement).selectionStart)).toBe(0);
  }

  // Verify select options still change cleanly while rotated (270 deg).
  const selectEl = viewer.locator("select.form-field-select").first();
  if ((await selectEl.count()) > 0) {
    const opts = await selectEl.evaluate((el) =>
      Array.from((el as HTMLSelectElement).options).map((o) => o.value),
    );
    const nonEmpty = opts.find((v) => v.length > 0);
    if (nonEmpty) {
      await selectEl.selectOption(nonEmpty);
      await expect(selectEl).toHaveValue(nonEmpty);
    }
  }
});

test("#1174, #1604, #1605 mask form values, show blank combobox placeholder, and render empty signature fields", async ({
  page,
}) => {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await replaceDocument(viewer, {
    name: "acroform-sample.pdf",
    buffer: ACROFORM_PDF,
    mimeType: "application/pdf",
  });

  await expect(viewer.locator("input.form-field-input").first()).toBeVisible();

  // Inject deterministic synthetic fields including an empty combobox (#1604) and empty signature (#1605).
  await viewer.evaluate(async (el) => {
    const host = el as VellumViewerElement & {
      renderer: { pageFormFields: Map<number, FormField[]> };
    };
    const fields: FormField[] = [
      {
        id: "0:0",
        pageIndex: 0,
        annotIndex: 0,
        name: "Applicant Name",
        type: "text",
        rect: { left: 0.1, top: 0.12, width: 0.45, height: 0.045 },
        value: "홍길동 신청서",
        checked: false,
        options: [],
        readOnly: false,
      },
      {
        id: "0:1",
        pageIndex: 0,
        annotIndex: 1,
        name: "Agree Terms",
        type: "checkbox",
        rect: { left: 0.1, top: 0.22, width: 0.035, height: 0.035 },
        value: "Yes",
        checked: true,
        options: [],
        readOnly: false,
      },
      {
        id: "0:2",
        pageIndex: 0,
        annotIndex: 2,
        name: "Role Choice",
        type: "select",
        rect: { left: 0.1, top: 0.3, width: 0.35, height: 0.045 },
        value: "",
        checked: false,
        options: ["Option 1", "Option 2"],
        readOnly: false,
      },
      {
        id: "0:3",
        pageIndex: 0,
        annotIndex: 3,
        name: "Applicant Signature",
        type: "signature" as FormField["type"],
        rect: { left: 0.1, top: 0.42, width: 0.4, height: 0.085 },
        value: "",
        checked: false,
        options: [],
        readOnly: false,
      },
    ];
    host.renderer.pageFormFields.set(0, fields);
    host.requestUpdate();
    await host.updateComplete;
  });

  // #1604: empty combobox must show blank/placeholder instead of Option 1, and allow selecting Option 1.
  const combo = viewer.locator('select[data-field-name="Role Choice"]');
  await expect(combo).toHaveValue("");
  const selectedLabel = await combo.evaluate(
    (el) => (el as HTMLSelectElement).selectedOptions[0]?.textContent?.trim() ?? "",
  );
  expect(selectedLabel).toBe("— Select —");
  await combo.selectOption("Option 1");
  await expect(combo).toHaveValue("Option 1");

  // #1605: empty signature field displays position, unsigned status, and unsupported notice.
  const sigBox = viewer.locator(
    '[data-field-type="signature"][data-field-name="Applicant Signature"]',
  );
  await expect(sigBox).toBeVisible();
  await expect(sigBox).toHaveAttribute("data-signature-status", "empty");
  await expect(sigBox).toContainText("Signature · Unsigned");
  await expect(sigBox).toContainText("Inline entry unsupported");

  // Capture saved document bytes before masking so we can prove immutability.
  const bytesBefore = await viewer.evaluate(async (el) => {
    const bytes = await (el as VellumViewerElement).saveDocument();
    return Array.from(bytes.slice(0, 256));
  });

  // #1174: enable masking and verify values, options, and check states are hidden & non-editable.
  const events: boolean[] = [];
  await viewer.evaluate((el) => {
    const win = window as unknown as { __maskEvents?: boolean[] };
    win.__maskEvents = [];
    el.addEventListener("mask-form-values-change", (e) => {
      win.__maskEvents?.push((e as CustomEvent<{ maskFormValues: boolean }>).detail.maskFormValues);
    });
    (el as VellumViewerElement).maskFormValues = true;
  });

  const notice = viewer.locator("[data-mask-forms-notice]");
  await expect(notice).toBeVisible();
  await expect(notice).toContainText("print");
  await expect(notice).toContainText("export");
  await expect(notice).toContainText("body text");

  const maskedInput = viewer.locator('input[data-field-name="Applicant Name"]');
  await expect(maskedInput).toHaveValue("••••••");
  await expect(maskedInput).toBeDisabled();
  await expect(maskedInput).toHaveAttribute("data-masked", "true");
  const bg = await maskedInput.evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(bg).toBe("rgb(226, 232, 240)"); // opaque #e2e8f0

  const maskedCheck = viewer.locator('[data-field-name="Agree Terms"][data-masked="true"]');
  await expect(maskedCheck).toHaveAttribute("role", "img");
  await expect(maskedCheck).toHaveAttribute("aria-disabled", "true");

  const maskedSelect = viewer.locator('select[data-field-name="Role Choice"]');
  await expect(maskedSelect).toBeDisabled();
  const maskedOptions = await maskedSelect.evaluate((el) =>
    Array.from((el as HTMLSelectElement).options).map((o) => o.textContent?.trim()),
  );
  expect(maskedOptions).toEqual(["Masked"]);

  const shadowText = await viewer.evaluate(
    (el) => el.shadowRoot?.querySelector(".form-layer")?.innerHTML ?? "",
  );
  expect(shadowText).not.toContain("홍길동 신청서");
  expect(shadowText).not.toContain("Option 1");
  expect(shadowText).not.toContain("Option 2");

  // Zooming preserves masked state.
  await viewer.getByRole("button", { name: "Zoom in" }).click();
  await expect(viewer.locator('input[data-field-name="Applicant Name"]')).toHaveValue("••••••");
  await expect(notice).toBeVisible();

  // Clicking "Show values" unmasks, emits mask-form-values-change, and restores original values & editability.
  await notice.locator('[data-action="unmask-form-values"]').click();
  await expect(notice).toHaveCount(0);
  await expect(viewer.locator('input[data-field-name="Applicant Name"]')).toHaveValue(
    "홍길동 신청서",
  );
  await expect(viewer.locator('input[data-field-name="Applicant Name"]')).toBeEnabled();
  await expect(viewer.locator('input[data-field-name="Agree Terms"]')).toBeChecked();

  const maskEvents = await viewer.evaluate(
    () => (window as unknown as { __maskEvents?: boolean[] }).__maskEvents ?? [],
  );
  expect(maskEvents).toEqual([false]);
  events.push(...maskEvents);

  const bytesAfter = await viewer.evaluate(async (el) => {
    const bytes = await (el as VellumViewerElement).saveDocument();
    return Array.from(bytes.slice(0, 256));
  });
  expect(bytesAfter).toEqual(bytesBefore);
});
