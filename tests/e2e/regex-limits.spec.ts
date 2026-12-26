import path from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { getMessages } from "../../packages/core/src/i18n.js";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { replaceDocument } from "./replace-document";

const pdf = "korean-sample.pdf";
const files = [pdf, "rich-korean-sample.docx", "korean-sample.xlsx", "korean-sample.pptx"];
const limitCode = "REGEX_LIMIT_EXCEEDED";

// Each group encloses one literal with no quantifiers. V occurs in all four fixtures.
const grouped = (depth: number) => `${"(".repeat(depth)}V${")".repeat(depth)}`;
const overLimit = ["V".repeat(257), grouped(13)];

async function openDocument(page: Page, file: string, locale: "ko" | "en" = "en") {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await viewer.evaluate((el, language) => el.setAttribute("locale", language), locale);
  await replaceDocument(viewer, path.resolve("tests/fixtures", file));
  await expect(viewer.locator('.page-slot[data-page="0"] .text-layer')).toContainText("Vellum", {
    timeout: 15_000,
  });
  return viewer;
}

async function search(viewer: Locator, pattern: string) {
  return viewer.evaluate(async (el, query) => {
    const engine = (el as VellumViewerElement).getEngine();
    const result = await engine.search(query, { regex: true });
    return result.matches.map((match) => match.pageIndex);
  }, pattern);
}

async function expectLimit(
  viewer: Locator,
  method: "search" | "redactSearchMatches",
  pattern: string,
) {
  const result = await viewer.evaluate(
    async (el, { method, pattern }) => {
      const host = el as VellumViewerElement;
      const engine = host.getEngine();
      const doc = engine.getState().document;
      if (!doc) throw new Error("Missing document");
      const epoch = host.getLoadEpoch();
      const revision = engine.getEditRevision();
      const readPages = () =>
        Promise.all(
          doc.pages.map(async ({ pageIndex }) => (await engine.getPageText(pageIndex)).fullText),
        );
      const original = await readPages();
      let code: string | undefined;
      try {
        await engine[method](pattern, { regex: true });
      } catch (error) {
        code = (error as { code?: string }).code;
      }
      await engine.getPendingEdits();
      const current = await readPages();
      return {
        code,
        loaded: engine.getState().loaded,
        sameDocument: host.getLoadEpoch() === epoch && engine.getState().document === doc,
        sameText: original.every((text, index) => current[index] === text),
        unedited: engine.getEditRevision() === revision && !engine.isDocumentDirty(),
      };
    },
    { method, pattern },
  );
  expect(result).toEqual({
    code: limitCode,
    loaded: true,
    sameDocument: true,
    sameText: true,
    unedited: true,
  });
}

for (const file of files) {
  test(`public search enforces regex length and nesting limits and recovers on ${file} (#1484)`, async ({
    page,
  }) => {
    const viewer = await openDocument(page, file);
    const original = await search(viewer, "[V]ellum");
    expect(original).toContain(0);
    expect(await search(viewer, "V".repeat(256))).toEqual([]);
    expect(await search(viewer, grouped(12))).toContain(0);
    for (const pattern of overLimit) {
      await expectLimit(viewer, "search", pattern);
      expect(await search(viewer, "[V]ellum")).toEqual(original);
    }
  });
}

for (const file of [pdf, "rich-korean-sample.docx"]) {
  test(`a nonresponding regex worker leaves ${file} open for a retry (#1484)`, async ({ page }) => {
    // Only the disposable matcher stalls. PDFium, document text and the deadline are real.
    let intercepted = false;
    if (file === pdf) {
      // Playwright cannot consistently intercept a nested worker's script across
      // browsers. Drop the second matching request inside the real PDF worker.
      await page.route(/\/pdf-worker\.js(?:\?|$)/, async (route) => {
        const response = await route.fetch();
        intercepted = true;
        const delay = `
          let remainingBeforeStall = 2;
          const send = Worker.prototype.postMessage;
          Worker.prototype.postMessage = function (request, ...args) {
            if (request?.regex instanceof RegExp && --remainingBeforeStall === 0) return;
            return send.call(this, request, ...args);
          };
        `;
        await route.fulfill({ response, body: (await response.text()) + delay });
      });
    } else {
      await page.route(
        /\/regex-worker\.js(?:\?|$)/,
        async (route) => {
          intercepted = true;
          await route.fulfill({
            contentType: "application/javascript",
            headers: { "Cross-Origin-Embedder-Policy": "require-corp" },
            body: "self.onmessage = () => {};",
          });
        },
        { times: 1 },
      );
    }
    const viewer = await openDocument(page, file);
    await expectLimit(viewer, file === pdf ? "redactSearchMatches" : "search", "[V]ellum");
    expect(intercepted).toBe(true);
    expect(await search(viewer, "[V]ellum")).toContain(0);
  });
}

test("redactSearchMatches rejects over-limit regexes without changing the live or saved PDF (#1484)", async ({
  page,
}) => {
  const viewer = await openDocument(page, pdf);
  const original = await search(viewer, "[V]ellum");
  expect(original).toContain(0);
  for (const pattern of overLimit) {
    await expectLimit(viewer, "redactSearchMatches", pattern);
    expect(await search(viewer, "[V]ellum")).toEqual(original);
  }
  const bytes = await viewer.evaluate(async (el) =>
    Array.from(await (el as VellumViewerElement).saveDocument()),
  );
  await replaceDocument(viewer, {
    name: "unchanged.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(bytes),
  });
  await expect(viewer.locator(".text-layer").first()).toContainText(
    "Vellum 한글 PDF 렌더링 테스트",
  );
  expect(await search(viewer, "[V]ellum")).toEqual(original);
});

for (const locale of ["ko", "en"] as const) {
  test(`PDF regex limits clear stale matches and allow a new search in ${locale} (#1484)`, async ({
    page,
  }) => {
    const viewer = await openDocument(page, pdf, locale);
    await page.setViewportSize({ width: 390, height: 820 });
    const ui = getMessages(locale).ui;
    await viewer.locator('[data-action="toggle-search"]').click();
    const bar = viewer.getByRole("search");
    const regex = bar.locator('[data-action="toggle-regex"]');
    const input = bar.getByRole("textbox");
    const status = bar.getByRole("status");
    const previous = bar.getByRole("button", { name: ui.prev, exact: true });
    const next = bar.getByRole("button", { name: ui.next, exact: true });
    const redact = bar.locator('[data-action="redact-matches"]');
    const errors = await viewer.evaluateHandle((el) => {
      const events: { code: string; message: string }[] = [];
      el.addEventListener("viewer-error", (event) => events.push((event as CustomEvent).detail));
      return events;
    });
    await regex.click();
    await expect(regex).toHaveAttribute("aria-pressed", "true");

    async function submit(pattern: string) {
      await input.fill(pattern);
      await input.press("Enter");
    }

    async function expectMatches() {
      await submit("페이[지]");
      await expect(status).toHaveText("1 / 3", { timeout: 15_000 });
      await expect(viewer.locator(".search-hit.active").first()).toBeVisible();
      await expect(input).not.toHaveAttribute("aria-invalid", "true");
      for (const button of [previous, next, redact]) await expect(button).toBeEnabled();
    }

    await expectMatches();
    for (const [index, pattern] of overLimit.entries()) {
      await submit(pattern);
      await expect(status).toHaveText(ui.regexLimitExceeded);
      await expect(status).toBeVisible();
      expect(await status.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await expect(input).toHaveValue(pattern);
      await expect(input).toHaveAttribute("aria-invalid", "true");
      await expect(input).toHaveAccessibleDescription(ui.regexLimitExceeded);
      await expect(viewer.locator(".search-hit")).toHaveCount(0);
      for (const button of [previous, next, redact]) await expect(button).toBeDisabled();
      const events = await errors.jsonValue();
      expect(events).toHaveLength(index + 1);
      expect(events[index]).toEqual({ code: limitCode, message: ui.regexLimitExceeded });
      await expectMatches();
    }
    expect(await errors.jsonValue()).toHaveLength(overLimit.length);
    await errors.dispose();
  });
}
