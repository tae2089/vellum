import path from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { getMessages } from "../../packages/core/src/i18n.js";
import { replaceDocument } from "./replace-document";

const PDF = path.resolve("tests/fixtures/korean-sample.pdf");
const damaged = getMessages("ko").errors.DOCUMENT_OPEN_FAILED;
const unsupported = getMessages("ko").errors.UNSUPPORTED_FORMAT;
const cases = [
  {
    name: "빈.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.alloc(0),
    reason: "파일이 비어 있습니다.",
    code: "RENDER_FAILED",
    diagnostic: /Invalid WASM allocation size/,
  },
  {
    name: "손상.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.7\n%%EOF\n"),
    reason: damaged,
    code: "DOCUMENT_OPEN_FAILED",
    diagnostic: /PDFium failed to open/,
  },
  {
    name: "손상.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: Buffer.from([0x50, 0x4b, 0x03, 0x04]),
    reason: damaged,
    code: "DOCUMENT_OPEN_FAILED",
    diagnostic: /Invalid ZIP archive/,
  },
  {
    name: "손상.png",
    mimeType: "image/png",
    buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]),
    reason: damaged,
    code: "UNKNOWN",
    // Native createImageBitmap diagnostics differ across browsers.
    diagnostic: /[a-z]/i,
  },
  {
    name: "손상.tiff",
    mimeType: "image/tiff",
    buffer: Buffer.from([0x49, 0x49, 42, 0, 8, 0, 0, 0]),
    reason: damaged,
    code: "DOCUMENT_OPEN_FAILED",
    diagnostic: /TIFF document contains no readable pages/,
  },
  {
    name: "모름.xyz",
    mimeType: "application/octet-stream",
    buffer: Buffer.from([1, 2, 3]),
    reason: unsupported,
    code: "UNSUPPORTED_FORMAT",
    diagnostic: /Unsupported document format/,
  },
];

async function openViewer(page: Page) {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await viewer.evaluate((el) => el.setAttribute("locale", "ko"));
  return viewer;
}

async function checkFailure(
  viewer: Locator,
  notice: Locator,
  prefix: string,
  sample: (typeof cases)[number],
) {
  const error = await viewer.evaluateHandle((el) => ({
    detail: new Promise<{ code: string; message: string }>((resolve) => {
      el.addEventListener("viewer-error", (e) => resolve((e as CustomEvent).detail), {
        once: true,
      });
    }),
  }));
  try {
    const { name, mimeType, buffer } = sample;
    await viewer.locator("#file-picker").setInputFiles({ name, mimeType, buffer });
    await expect(notice).toHaveText(`${prefix} ${name} — ${sample.reason}`, { timeout: 15_000 });
    const diagnostic = await error.evaluate(({ detail }) => detail);
    expect(diagnostic.code).toBe(sample.code);
    expect(diagnostic.message).toMatch(sample.diagnostic);
    await expect(notice).not.toContainText(diagnostic.message);
  } finally {
    await error.dispose();
  }
}

test("initial failures show localized reasons while viewer-error preserves diagnostics (#1266, #1644)", async ({
  page,
}) => {
  const viewer = await openViewer(page);
  const notice = viewer.locator(".error-banner");
  for (const sample of cases) {
    await checkFailure(viewer, notice, "오류:", sample);
    if (!sample.buffer.length) {
      await viewer.evaluate((el) => el.setAttribute("locale", "en"));
      await expect(notice).toHaveText("Error: 빈.pdf — The file is empty.");
      await viewer.evaluate((el) => el.setAttribute("locale", "ko"));
    }
  }
  await replaceDocument(viewer, PDF);
  await expect(notice).toHaveCount(0);
  await expect(viewer.locator(".text-layer").first()).toContainText("Vellum 한글 PDF");
});

test("failed replacements keep the open document usable and clear the notice on success (#1644)", async ({
  page,
}) => {
  const viewer = await openViewer(page);
  await replaceDocument(viewer, PDF);
  const banner = viewer.getByTestId("load-error-banner");
  for (const sample of cases) {
    await checkFailure(viewer, banner.locator("span"), "파일을 열지 못했습니다:", sample);
    await expect(banner).toHaveRole("alert");
    await expect(viewer.locator(".error-banner")).toHaveCount(0);
    await expect(viewer.locator(".text-layer").first()).toContainText("Vellum 한글 PDF");
  }
  await viewer.evaluate((el) => el.setAttribute("locale", "en"));
  await expect(banner.locator("span")).toHaveText(
    "Failed to open file: 모름.xyz — Unsupported document format.",
  );
  await viewer.getByRole("button", { name: "Next", exact: true }).click();
  await expect(viewer.locator(".page-input")).toHaveValue("2");
  await expect(viewer.locator('.page-slot[data-page="1"] .text-layer')).toContainText("2페이지");
  await replaceDocument(viewer, PDF);
  await expect(banner).toHaveCount(0);
  await expect(viewer.locator(".page-input")).toHaveValue("1");
});

test("both failure surfaces strip controls, normalize spaces and bound the displayed name (#1609)", async ({
  page,
}) => {
  const viewer = await openViewer(page);
  const file = {
    name: `검\u202e토\u2069\u007f   문서${"x".repeat(150)}.xyz`,
    mimeType: "application/octet-stream",
    buffer: Buffer.from([1, 2, 3]),
  };
  const display = `검토 문서${"x".repeat(114)}…`;
  const picker = viewer.locator("#file-picker");
  await picker.setInputFiles(file);
  const initial = viewer.locator(".error-banner");
  await expect(initial).toHaveText(`오류: ${display} — ${unsupported}`);
  expect(await initial.textContent()).toContain(display);
  await replaceDocument(viewer, PDF);
  await picker.setInputFiles(file);
  const banner = viewer.getByTestId("load-error-banner");
  await expect(banner.locator("span")).toHaveText(
    `파일을 열지 못했습니다: ${display} — ${unsupported}`,
  );
  expect(await banner.textContent()).toContain(display);
  await banner.getByRole("button", { name: "닫기" }).click();
  await expect(banner).toHaveCount(0);
  await expect(viewer.locator(".page-input")).toHaveValue("1");
});

test("local file size limits have their own explanation in both languages", async ({ page }) => {
  const viewer = await openViewer(page);
  await viewer.evaluate((el) => el.setAttribute("max-document-bytes", "8"));
  await viewer.locator("#file-picker").setInputFiles(PDF);
  const notice = viewer.locator(".error-banner");
  await expect(notice).toContainText("파일이 허용된 크기를 초과했습니다.");
  await viewer.evaluate((el) => el.setAttribute("locale", "en"));
  await expect(notice).toContainText("The file exceeds the size limit.");
});
