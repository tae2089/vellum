import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { replaceDocument } from "./replace-document";

const PDF = path.resolve("tests/fixtures/korean-sample.pdf");
const messages = {
  ko: {
    invalidRegex: "정규식 문법이 올바르지 않습니다.",
    searchFailed: "검색에 실패했습니다.",
    noResults: "결과 없음",
  },
  en: {
    invalidRegex: "Invalid regular expression.",
    searchFailed: "Search failed.",
    noResults: "No results",
  },
};
type Locale = keyof typeof messages;
type Failure = "INVALID_REGEX" | "SEARCH_FAILED";

async function openSearch(page: Page, locale: Locale) {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  const setLocale = (language: Locale) =>
    viewer.evaluate((el, value) => el.setAttribute("locale", value), language);
  await setLocale(locale);
  await replaceDocument(viewer, PDF);
  await expect(viewer.locator(".text-layer").first()).toContainText("Vellum 한글 PDF");
  await viewer
    .locator(".toolbar")
    .getByRole("button", {
      name: locale === "ko" ? "검색" : "Search",
      exact: true,
    })
    .click();

  const bar = viewer.getByRole("search");
  const input = bar.getByRole("textbox");
  const count = bar.locator(".search-count");
  const redact = bar.locator('[data-action="redact-matches"]');
  const hits = viewer.locator(".search-hit");
  const events = await viewer.evaluateHandle((el) => {
    const details: { code: string; message: string }[] = [];
    el.addEventListener("viewer-error", (event) => details.push((event as CustomEvent).detail));
    return details;
  });

  async function submit(query: string) {
    await input.fill(query);
    await input.press("Enter");
  }

  async function expectMatches() {
    await expect(count).toHaveText("1 / 3", { timeout: 15_000 });
    await expect(input).not.toHaveAttribute("aria-invalid", "true");
    await expect(redact).toBeEnabled();
    await expect(viewer.locator(".search-hit.active").first()).toBeVisible();
  }

  async function expectFailure(code: Failure, query: string, total: number) {
    const reason = code === "INVALID_REGEX" ? "invalidRegex" : "searchFailed";
    await expect(count).toHaveRole("status");
    await expect(count).toHaveText(messages[locale][reason]);
    await expect(count).toBeVisible();
    await expect(input).toHaveValue(query);
    if (code === "INVALID_REGEX") await expect(input).toHaveAttribute("aria-invalid", "true");
    await expect(hits).toHaveCount(0);
    await expect(redact).toBeDisabled();
    const other = locale === "ko" ? "en" : "ko";
    await setLocale(other);
    await expect(count).toHaveText(messages[other][reason]);
    await setLocale(locale);
    await expect(count).toHaveText(messages[locale][reason]);

    const details = await events.jsonValue();
    expect(details).toHaveLength(total);
    expect(details[total - 1]).toEqual({ code, message: expect.stringMatching(/\S/) });
    expect(details[total - 1].message).not.toContain(query);
  }

  await submit("페이지");
  await expectMatches();
  return { viewer, bar, input, count, redact, hits, events, submit, expectMatches, expectFailure };
}

for (const locale of ["ko", "en"] as const) {
  test(`invalid regexes are distinct from zero results and recover in ${locale} (#1263)`, async ({
    page,
  }) => {
    const search = await openSearch(page, locale);
    const regex = search.bar.locator('[data-action="toggle-regex"]');
    await regex.click();
    await expect(regex).toHaveAttribute("aria-pressed", "true");
    const invalid = ["[", "(", "a{2"];
    for (const [index, pattern] of invalid.entries()) {
      await search.submit(pattern);
      await search.expectFailure("INVALID_REGEX", pattern, index + 1);
      await search.submit("페이지");
      await search.expectMatches();
    }
    await search.submit("결과없는검색어");
    await expect(search.count).toHaveText(messages[locale].noResults);
    await expect(search.input).not.toHaveAttribute("aria-invalid", "true");
    await expect(search.hits).toHaveCount(0);
    await expect(search.redact).toBeDisabled();
    expect(await search.events.jsonValue()).toHaveLength(invalid.length);
  });

  test(`a search failure allows a retry without disclosing the query in ${locale} (#1263)`, async ({
    page,
  }) => {
    const search = await openSearch(page, locale);
    await search.viewer.evaluate((el) => {
      const engine = (el as VellumViewerElement).getEngine();
      const original = engine.search;
      engine.search = async (query) => {
        engine.search = original;
        throw new Error(`Simulated engine error: ${query}`);
      };
    });
    // Re-submit the current query so stale matches cannot be cleared by editing the input.
    await search.bar
      .getByRole("button", {
        name: locale === "ko" ? "검색" : "Search",
        exact: true,
      })
      .click();
    await search.expectFailure("SEARCH_FAILED", "페이지", 1);
    await search.input.press("Enter");
    await search.expectMatches();
    expect(await search.events.jsonValue()).toHaveLength(1);
  });
}
