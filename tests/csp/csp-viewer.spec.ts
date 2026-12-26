import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CspReport } from "./main";

const sample = path.resolve("tests/fixtures/korean-sample.pdf");
const firstPage = '.page-slot[data-page="0"]';

async function report(page: Page) {
  return page.evaluate(() => (window as Window & { cspReport: CspReport }).cspReport);
}

async function openDocument(page: Page, enforce: boolean) {
  const response = await page.goto(enforce ? "/" : "/?baseline=1");
  if (!response?.ok()) throw new Error("Production test host did not load");
  const headers = response.headers();
  expect(headers["cross-origin-opener-policy"]).toBe("same-origin");
  expect(headers["cross-origin-embedder-policy"]).toBe("require-corp");
  const csp = headers["content-security-policy"];
  if (enforce) {
    expect(csp.split("; ")).toEqual([
      "default-src 'self'",
      "img-src 'self' data: blob:",
      "object-src 'none'",
      "base-uri 'self'",
      "script-src 'self' 'wasm-unsafe-eval'",
      "style-src 'self'",
      "worker-src 'self'",
      "require-trusted-types-for 'script'",
      "trusted-types lit-html vellum-host vellum-worker",
    ]);
  } else {
    expect(csp).toBeUndefined();
  }
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();
  await viewer.locator("#file-picker").setInputFiles(sample);
  const slot = viewer.locator(firstPage);
  await expect(slot.locator(".text-layer span").first()).toHaveText(
    "Vellum 한글 PDF 렌더링 테스트",
    {
      timeout: 15_000,
    },
  );
  await expect(slot.locator("canvas")).toBeVisible();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  return viewer;
}

async function geometry(viewer: Locator) {
  return viewer.locator(firstPage).evaluate((slot) => {
    const page = slot.querySelector("canvas")?.getBoundingClientRect();
    if (!page) throw new Error("Missing page canvas");
    const lines = Array.from(slot.querySelectorAll(".text-layer > span"), (span) => {
      const { x, y, width, height } = span.getBoundingClientRect();
      return { x: x - page.x, y: y - page.y, width, height };
    });
    return { width: page.width, height: page.height, lines };
  });
}

async function search(viewer: Locator) {
  await viewer.locator('[data-action="toggle-search"]').click();
  const search = viewer.getByRole("search");
  const input = search.getByRole("textbox");
  const status = search.getByRole("status");
  const match = viewer.locator(`${firstPage} .search-hit.active`).first();
  await input.fill("다람쥐");
  await input.press("Enter");
  await expect(status).toHaveText("1 / 1");
  await expect(match).toBeInViewport();
  await search.locator('[data-action="toggle-regex"]').click();
  await input.fill("페이[지]");
  await input.press("Enter");
  await expect(status).toHaveText("1 / 3");
  await expect(match).toBeInViewport();
  await input.press("Escape");
  await expect(search).toBeHidden();
}

async function annotateAndSave(page: Page, viewer: Locator) {
  await viewer.locator('[data-tool="rectangle"]').click();
  const layer = viewer.locator(`${firstPage} .annotation-layer`);
  const box = await layer.boundingBox();
  if (!box) throw new Error("Missing annotation layer");
  await page.mouse.move(box.x + box.width * 0.12, box.y + box.height * 0.24);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.34, { steps: 6 });
  await page.mouse.up();
  const mark = layer.locator('.annot-item[data-annot-type="rectangle"]');
  await expect(mark).toBeInViewport();
  const rect = await mark.boundingBox();
  if (!rect) throw new Error("Missing annotation geometry");
  expect(Math.abs(rect.width - box.width * 0.48)).toBeLessThan(5);
  expect(Math.abs(rect.height - box.height * 0.1)).toBeLessThan(5);
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    viewer.locator('[data-action="save-pdf"]').click(),
  ]);
  expect(await download.failure()).toBeNull();
  const saved = await readFile(await download.path(), "latin1");
  expect(saved.startsWith("%PDF-")).toBe(true);
  expect(/\/Subtype\s*\/Square\b/.test(saved)).toBe(true);
}

test("production PDF text, search, annotation and save under enforced CSP (#1165)", async ({
  page,
  browserName,
  browser,
}) => {
  let errors = 0;
  page.on("pageerror", () => errors++);
  // Use independent browser caches so the second Worker always receives
  // its own response headers, including the Trusted Types policy.
  const reference = await browser.newPage({ viewport: page.viewportSize(), deviceScaleFactor: 1 });
  reference.on("pageerror", () => errors++);
  const baseline = await geometry(await openDocument(reference, false));
  expect(baseline.lines.length).toBeGreaterThan(1);
  expect(await report(reference)).toMatchObject({
    enforced: false,
    worker: 0,
    pdfium: 0,
    core: 0,
    loads: 1,
    errors: 0,
  });

  await reference.close();
  const viewer = await openDocument(page, true);
  const actual = await geometry(viewer);
  expect(actual.width).toBe(baseline.width);
  expect(actual.height).toBe(baseline.height);
  expect(actual.lines).toHaveLength(baseline.lines.length);
  for (const [index, line] of actual.lines.entries()) {
    for (const key of ["x", "y", "width", "height"] as const) {
      expect(line[key]).toBeGreaterThan(0);
      expect(Math.abs(line[key] - baseline.lines[index][key])).toBeLessThanOrEqual(1);
    }
  }
  await search(viewer);
  await annotateAndSave(page, viewer);

  const counts = await report(page);
  expect(counts).toMatchObject({
    enforced: true,
    loads: 1,
    saves: 1,
    errors: 0,
    rejected: 0,
    styleViolations: 0,
    violations: 0,
  });
  if (browserName === "chromium") expect(counts.trustedTypes).toBe(true);
  if (counts.trustedTypes) {
    expect(counts.worker).toBeGreaterThan(0);
    expect(counts.pdfium).toBeGreaterThan(0);
    expect(counts.core).toBeGreaterThan(0);
    expect(counts.modules).toBeGreaterThanOrEqual(2);
    expect(counts.regex).toBeGreaterThan(0);
  }
  expect(errors).toBe(0);
});
