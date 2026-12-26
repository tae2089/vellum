import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { replaceDocument } from "./replace-document";

const pdf = path.resolve("tests/fixtures/korean-sample.pdf");
const labels = {
  ko: { toolbar: "문서 도구 모음", search: "검색", input: "문서 내 검색...", close: "닫기" },
  en: {
    toolbar: "Document toolbar",
    search: "Search",
    input: "Search in document...",
    close: "Close",
  },
};

async function openDocument(page: Page, locale: keyof typeof labels) {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await viewer.evaluate((el, value) => el.setAttribute("locale", value), locale);
  await replaceDocument(viewer, pdf);
  await expect(viewer.locator('.page-slot[data-page="0"] .text-layer')).toContainText(
    "Vellum 한글 PDF 렌더링 테스트",
    { timeout: 15_000 },
  );
  const names = labels[locale];
  const opener = viewer
    .getByRole("toolbar", { name: names.toolbar, exact: true })
    .getByRole("button", { name: names.search, exact: true });
  const bar = viewer.getByRole("search", { name: names.search, exact: true });
  const input = bar.getByRole("textbox", { name: names.input, exact: true });
  const close = bar.getByRole("button", { name: names.close, exact: true });
  await expect(opener).toHaveAttribute("aria-pressed", "false");
  await expect(opener).toHaveAttribute("aria-expanded", "false");
  await expect(bar).toBeHidden();

  async function search(query: "페이지" | "Vellum") {
    // Locator.fill() and Locator.press() would give the field focus and mask a broken opener.
    if (query === "페이지") await page.keyboard.insertText(query);
    else await page.keyboard.type(query);
    await expect(input).toBeFocused();
    await expect(input).toHaveValue(query);
    await expect(opener).toHaveAttribute("aria-pressed", "true");
    await expect(opener).toHaveAttribute("aria-expanded", "true");
    await expect(opener).toHaveAttribute("aria-controls", "document-search");
    await expect(bar).toHaveId("document-search");
    await expect(bar).toMatchAriaSnapshot(`
      - search "${names.search}":
        - textbox "${names.input}"
    `);
    await page.keyboard.press("Enter");
    const expected = query === "페이지" ? "1 / 3" : /^1 \/ [1-9]\d*$/;
    await expect(bar.getByRole("status")).toHaveText(expected, { timeout: 15_000 });
    await expect(
      viewer.locator('.page-slot[data-page="0"] .search-hit.active').first(),
    ).toBeVisible();
    await expect(input).toBeFocused();
  }

  async function expectRestored() {
    await expect(bar).toBeHidden();
    await expect(opener).toHaveAttribute("aria-pressed", "false");
    await expect(opener).toHaveAttribute("aria-expanded", "false");
    await expect(opener).not.toHaveAttribute("aria-controls");
    await expect(opener).toBeFocused();
  }

  return { opener, input, close, search, expectRestored };
}

test("search follows a deferred Lit render without stealing newer host focus (#1267)", async ({
  page,
}) => {
  const { opener, input, expectRestored } = await openDocument(page, "en");
  await page.locator("vellum-viewer").evaluate((el) => {
    const host = el as HTMLElement & { scheduleUpdate(): void | Promise<void> };
    const schedule = host.scheduleUpdate;
    host.scheduleUpdate = async () => {
      await new Promise(requestAnimationFrame);
      await schedule.call(host);
    };
  });
  await opener.click();
  await expect(input).toBeFocused();
  await page.keyboard.press("Escape");
  await expectRestored();
  const pages = page.getByRole("tab", { name: "Pages" });
  await pages.focus();
  await page.keyboard.press("ControlOrMeta+f");
  await expect(input).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(input).toBeHidden();
  await expect(pages).toBeFocused();
  await opener.evaluate((button) => {
    const field = document.createElement("input");
    field.id = "host-destination";
    document.body.prepend(field);
    (button as HTMLElement).click();
    field.focus();
  });
  await expect(input).toBeVisible();
  await expect(page.locator("#host-destination")).toBeFocused();
});

test("a toolbar click accepts Korean text immediately and restores focus after closing (#1267)", async ({
  page,
}) => {
  const { opener, search, close, expectRestored } = await openDocument(page, "ko");
  await opener.click();
  await search("페이지");
  await page.keyboard.press("Escape");
  await expectRestored();

  await opener.click();
  await search("Vellum");
  await close.click();
  await expectRestored();
});

test("Enter and Space on the toolbar button move focus into the named search field (#1267)", async ({
  page,
}) => {
  const { opener, search, expectRestored } = await openDocument(page, "en");
  await opener.focus();
  for (const key of ["Enter", "Space"]) {
    await page.keyboard.press(key);
    await search(key === "Enter" ? "Vellum" : "페이지");
    await page.keyboard.press("Escape");
    await expectRestored();
  }
});

test.describe("touch search", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 750 } });

  test("one tap opens search for typing and the close button returns focus (#1267)", async ({
    page,
  }) => {
    const { opener, input, search, close, expectRestored } = await openDocument(page, "ko");
    await opener.tap();
    await expect(input).toBeFocused();
    await expect(input).toBeInViewport();
    await search("페이지");
    await close.tap();
    await expectRestored();
  });
});
