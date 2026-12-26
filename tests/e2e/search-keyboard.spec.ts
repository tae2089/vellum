import path from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";

const FIXTURE_PDF = path.resolve(process.cwd(), "tests/fixtures/korean-sample.pdf");

async function openSearch(page: Page) {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await viewer.locator("#file-picker").setInputFiles(FIXTURE_PDF);
  await expect(viewer.locator('.page-slot[data-page="0"] .text-layer span').first()).toContainText(
    "Vellum 한글 PDF 렌더링 테스트",
    { timeout: 15_000 },
  );
  const opener = viewer
    .getByRole("toolbar", { name: "Document toolbar" })
    .getByRole("button", { name: "Search", exact: true });
  await opener.click();
  const bar = viewer.getByRole("search");
  const input = bar.getByRole("textbox");
  await expect(input).toBeVisible();
  return { viewer, opener, bar, input, count: bar.getByRole("status") };
}

test("Shift+Enter starts at the last hit, wraps in both directions and restores focus on Escape (#1243)", async ({
  page,
}) => {
  const { viewer, opener, bar, input, count } = await openSearch(page);
  const pageNumber = viewer.locator(".page-input");
  const lastHit = viewer.locator('.page-slot[data-page="1"] .search-hit').last();
  await input.fill("페이지");
  await input.press("Shift+Enter");
  await expect(count).toHaveText("3 / 3", { timeout: 15_000 });
  await expect(pageNumber).toHaveValue("2");
  await expect(lastHit).toHaveClass(/\bactive\b/);
  await expect(lastHit).toBeVisible();

  await input.press("Enter");
  await expect(count).toHaveText("1 / 3");
  await expect(pageNumber).toHaveValue("1");
  await expect(
    viewer.locator('.page-slot[data-page="0"] .search-hit.active').first(),
  ).toBeVisible();
  await input.press("Shift+Enter");
  await expect(count).toHaveText("3 / 3");
  await expect(lastHit).toHaveClass(/\bactive\b/);
  await input.press("Shift+Enter");
  await expect(count).toHaveText("2 / 3");

  await input.press("Escape");
  await expect(bar).toBeHidden();
  await expect(opener).toHaveAttribute("aria-pressed", "false");
  await expect(opener).toBeFocused();
});

test("the search shortcut returns focus to the original control on Escape (#1243)", async ({
  page,
}) => {
  const { viewer, bar, input } = await openSearch(page);
  await input.press("Escape");
  const tab = viewer.getByRole("tab", { name: "Pages" });
  await tab.focus();
  await page.keyboard.press("ControlOrMeta+f");
  await expect(input).toBeFocused();
  await bar.getByRole("button", { name: "Regex" }).press("Escape");
  await expect(bar).toBeHidden();
  await expect(tab).toBeFocused();
});

test("Escape in a host input does not move focus back into the viewer", async ({ page }) => {
  const { input } = await openSearch(page);
  await expect(input).toBeFocused();
  await page.evaluate(() => {
    const field = document.createElement("input");
    field.id = "host-field";
    document.body.prepend(field);
  });
  const field = page.locator("#host-field");
  await field.press("Escape");
  await expect(field).toBeFocused();
});

test("Shift+Enter searches the edited query and clears stale highlights for no results (#1243)", async ({
  page,
}) => {
  const { viewer, bar, input, count } = await openSearch(page);
  await input.fill("다람쥐");
  await input.press("Enter");
  await expect(count).toHaveText("1 / 1", { timeout: 15_000 });
  await input.fill("페이지");
  await input.press("Shift+Enter");
  await expect(count).toHaveText("3 / 3");
  await input.fill("결과없는검색어");
  await input.press("Shift+Enter");
  await expect(count).toHaveText("No results");
  await expect(viewer.locator(".search-hit")).toHaveCount(0);
  await expect(bar.getByRole("button", { name: "Prev" })).toBeDisabled();
  await expect(bar.getByRole("button", { name: "Next" })).toBeDisabled();
});

async function pressImeEnter(input: Locator, shiftKey: boolean, legacy: boolean) {
  return input.evaluate(
    (element, options) => {
      const event = new KeyboardEvent("keydown", {
        key: "Enter",
        shiftKey: options.shiftKey,
        isComposing: !options.legacy,
        bubbles: true,
        composed: true,
        cancelable: true,
      });
      // Some IMEs report keyCode 229 without setting isComposing.
      if (options.legacy) Object.defineProperty(event, "keyCode", { value: 229 });
      return element.dispatchEvent(event);
    },
    { shiftKey, legacy },
  );
}

test("IME Enter and Shift+Enter neither submit nor navigate before composition ends (#1243)", async ({
  page,
}) => {
  const { input, count } = await openSearch(page);
  async function expectImeIgnored(expected: string) {
    for (const legacy of [false, true]) {
      for (const shiftKey of [false, true]) {
        expect(await pressImeEnter(input, shiftKey, legacy)).toBe(true);
        await expect(count).toHaveText(expected);
      }
    }
  }

  await input.fill("페이지");
  await expectImeIgnored("");
  await input.press("Enter");
  await expect(count).toHaveText("1 / 3", { timeout: 15_000 });
  await expectImeIgnored("1 / 3");
  await input.press("Shift+Enter");
  await expect(count).toHaveText("3 / 3");
});
