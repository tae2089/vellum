import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";

const FIXTURE_PDF = path.resolve(process.cwd(), "tests/fixtures/korean-sample.pdf");
const ENCRYPTED_PDF = path.resolve(process.cwd(), "tests/fixtures/encrypted-sample.pdf");

test("loads remote PDF via custom headers and HTTP 206 Range chunks", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  const pdfBytes = fs.readFileSync(FIXTURE_PDF);
  const headers = {
    "accept-ranges": "bytes",
    "content-type": "application/pdf",
    etag: '"vellum-korean-1"',
  };
  let rangeRequests = 0;
  let fullGets = 0;
  let sawAuthHeader = true;

  await page.route("**/remote-range-sample.pdf", async (route) => {
    const req = route.request();
    const auth = req.headers().authorization;
    if (auth !== "Bearer vellum-test-token") sawAuthHeader = false;

    if (req.method() === "HEAD") {
      await route.fulfill({
        status: 200,
        headers: {
          ...headers,
          "content-length": String(pdfBytes.byteLength),
        },
        body: "",
      });
      return;
    }

    const range = req.headers().range ?? "";
    const match = /bytes=(\d+)-(\d+)/.exec(range);
    if (!match) {
      fullGets++;
      await route.fulfill({ status: 200, headers, body: pdfBytes });
      return;
    }
    rangeRequests += 1;
    const start = Number(match[1]);
    const end = Math.min(Number(match[2]), pdfBytes.byteLength - 1);
    const slice = pdfBytes.subarray(start, end + 1);
    await route.fulfill({
      status: 206,
      headers: {
        ...headers,
        "content-range": `bytes ${start}-${end}/${pdfBytes.byteLength}`,
        "content-length": String(slice.byteLength),
      },
      body: slice,
    });
  });

  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();

  await viewer.evaluate(async (el) => {
    const host = el as unknown as {
      loadDocument(
        src: string,
        opts: { headers: Record<string, string>; rangeChunkSize: number },
      ): Promise<void>;
    };
    await host.loadDocument("/remote-range-sample.pdf", {
      headers: { authorization: "Bearer vellum-test-token" },
      rangeChunkSize: 16_384,
    });
  });

  expect(sawAuthHeader).toBe(true);
  expect(rangeRequests).toBeGreaterThanOrEqual(2);
  expect(fullGets).toBe(0);
  await expect(viewer.locator("text=/ 2")).toBeVisible({ timeout: 15_000 });
  await expect(viewer.locator('.page-slot[data-page="0"] .text-layer span').first()).toContainText(
    "Vellum 한글 PDF 렌더링 테스트",
    { timeout: 15_000 },
  );
  expect(pageErrors).toEqual([]);
});

test("prompts for password on encrypted PDF, rejects wrong password, and unlocks", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();

  await viewer.locator("#file-picker").setInputFiles(ENCRYPTED_PDF);
  const modal = viewer.locator("vellum-password-modal");
  await expect(modal).toBeVisible({ timeout: 15_000 });

  const input = modal.locator(".password-input");
  await input.fill("wrong");
  await modal.locator('button[data-pwd-action="submit"]').click();
  await expect(modal.locator(".password-error")).toContainText("Incorrect password", {
    timeout: 10_000,
  });

  await input.fill("vellum123");
  await modal.locator('button[data-pwd-action="submit"]').click();
  await expect(modal).toBeHidden({ timeout: 15_000 });
  await expect(viewer.locator("text=/ 2")).toBeVisible({ timeout: 15_000 });
  await expect(viewer.locator('.page-slot[data-page="0"] .text-layer span').first()).toContainText(
    "Vellum 한글 PDF 렌더링 테스트",
    { timeout: 15_000 },
  );
  expect(pageErrors).toEqual([]);
});
