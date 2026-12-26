import path from "node:path";
import { expect, type Locator, test } from "@playwright/test";
import { replaceDocument } from "./replace-document";

const PDF = path.resolve("tests/fixtures/korean-sample.pdf");
const DESKTOP = { width: 1280, height: 750 };
const MOBILE = { width: 390, height: 750 };

async function expectControlsInView(bar: Locator) {
  // Check before clicking so Playwright's automatic scrolling cannot hide clipping.
  await expect(bar).toBeInViewport({ ratio: 1 });
  const clipped = await bar.evaluate((el) => {
    const bounds = el.getBoundingClientRect();
    return Array.from(el.querySelectorAll("button, input, [role=status]"))
      .filter((control) => {
        const box = control.getBoundingClientRect();
        return (
          box.left < bounds.left ||
          box.right > bounds.right ||
          box.top < bounds.top ||
          box.bottom > bounds.bottom
        );
      })
      .map((control) => control.textContent?.trim() || control.className);
  });
  expect(clipped).toEqual([]);
}

for (const locale of ["ko", "en"] as const) {
  test(`search controls remain usable after resizing the viewport and viewer in ${locale} (#1242)`, async ({
    page,
  }) => {
    await page.setViewportSize(DESKTOP);
    await page.goto("/");
    const viewer = page.locator("vellum-viewer");
    await expect(viewer).toBeVisible();
    await viewer.evaluate((el, locale) => el.setAttribute("locale", locale), locale);
    await replaceDocument(viewer, PDF);

    const ko = locale === "ko";
    const search = { name: ko ? "검색" : "Search", exact: true };
    const open = viewer.locator(".toolbar").getByRole("button", search);
    const bar = viewer.getByRole("search");
    const input = bar.getByRole("textbox");
    const count = bar.getByRole("status");
    const next = bar.getByRole("button", { name: ko ? "다음" : "Next" });
    const prev = bar.getByRole("button", { name: ko ? "이전" : "Prev" });
    const close = bar.getByRole("button", { name: ko ? "닫기" : "Close" });

    await open.click();
    await input.fill("페이지");
    await input.press("Enter");
    await expect(count).toHaveText("1 / 3");
    await expectControlsInView(bar);
    await page.setViewportSize(MOBILE);
    await expectControlsInView(bar);
    await expect(count).toBeVisible();
    await next.click();
    await expect(count).toHaveText("2 / 3");
    await prev.click();
    await expect(count).toHaveText("1 / 3");
    await close.click();
    await expect(bar).toBeHidden();

    await open.click();
    await expect(prev).toBeDisabled();
    await expect(next).toBeDisabled();
    await expectControlsInView(bar);
    await input.fill("페이지");
    await bar.getByRole("button", search).click();
    await expect(count).toHaveText("1 / 3");
    await expectControlsInView(bar);
    await page.setViewportSize(DESKTOP);
    await expectControlsInView(bar);

    // A narrow embed on a wide screen must respond to its own available width.
    await viewer.evaluate((el) => {
      (el as HTMLElement).style.width = "320px";
    });
    await expectControlsInView(bar);
    await next.click();
    await expect(count).toHaveText("2 / 3");
    await close.click();
    await expect(bar).toBeHidden();
  });
}
