import path from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { buildTextPdf } from "../../scripts/perf-bench-fixtures.mjs";
import { replaceDocument } from "./replace-document";

function thumbnail(viewer: Locator, number: number) {
  return viewer
    .getByRole("tabpanel", { name: "Pages" })
    .getByRole("button", { name: `Page ${number}`, exact: true });
}

async function expectCurrent(viewer: Locator, number: number) {
  await expect(viewer.locator(".page-input")).toHaveValue(String(number));
  await expect(viewer.locator('.thumb-item [aria-current="page"]')).toHaveCount(1);
  await expect(thumbnail(viewer, number)).toHaveAttribute("aria-current", "page");
}

async function moveFocus(page: Page, key: string, target: Locator) {
  // Inspect the real event after dispatch, even if the thumbnail stopped propagation.
  const observed = await page.evaluateHandle(() => {
    const state: { event?: KeyboardEvent } = {};
    window.addEventListener(
      "keydown",
      (event) => {
        state.event = event;
      },
      { capture: true, once: true },
    );
    return state;
  });
  try {
    await page.keyboard.press(key);
    expect(await observed.evaluate(({ event }) => event?.defaultPrevented), key).toBe(true);
  } finally {
    await observed.dispose();
  }
  await expect(target).toBeFocused();
  await expect(target).toBeInViewport();
}

test("thumbnail navigation moves focus before Enter changes the current page (#1268)", async ({
  page,
  browserName,
}) => {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await replaceDocument(viewer, path.resolve("tests/fixtures/korean-sample.pdf"));
  await expectCurrent(viewer, 1);
  await viewer.getByRole("tab", { name: "Pages" }).focus();
  if (browserName === "webkit") {
    // WebKit can skip native buttons during sequential Tab navigation.
    await moveFocus(page, "ArrowDown", thumbnail(viewer, 1));
  } else {
    await page.keyboard.press("Tab");
    await expect(thumbnail(viewer, 1)).toBeFocused();
  }
  await moveFocus(page, "ArrowDown", thumbnail(viewer, 2));
  await expectCurrent(viewer, 1);
  await page.keyboard.press("Enter");
  await expectCurrent(viewer, 2);
  await expect(viewer.locator('.page-slot[data-page="1"]')).toBeInViewport();
  await expect(thumbnail(viewer, 2)).toBeFocused();
  await moveFocus(page, "ArrowUp", thumbnail(viewer, 1));
  await expectCurrent(viewer, 2);
  await page.keyboard.press("Enter");
  await expectCurrent(viewer, 1);
});

test("virtual thumbnail focus survives moving to the end and back in a 120-page PDF (#1268)", async ({
  page,
}) => {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await replaceDocument(viewer, {
    name: "thumbnail-navigation.pdf",
    mimeType: "application/pdf",
    buffer: buildTextPdf(120),
  });
  const first = thumbnail(viewer, 1);
  const last = thumbnail(viewer, 120);
  await expectCurrent(viewer, 1);
  await expect(last).toHaveCount(0);
  await viewer.getByRole("tab", { name: "Pages" }).focus();
  await moveFocus(page, "ArrowDown", first);
  await moveFocus(page, "End", last);
  await expect(first).toHaveCount(0);
  // Left/right inside the list must not turn pages and evict the focused row.
  await moveFocus(page, "ArrowLeft", thumbnail(viewer, 119));
  await moveFocus(page, "ArrowRight", last);
  await expect(viewer.locator(".page-input")).toHaveValue("1");
  await page.keyboard.press("Enter");
  await expectCurrent(viewer, 120);
  await expect(viewer.locator('.page-slot[data-page="119"]')).toBeInViewport();
  await expect(last).toBeFocused();

  await moveFocus(page, "Home", first);
  await expect(last).toHaveCount(0);
  await expect(viewer.locator(".page-input")).toHaveValue("120");
  await moveFocus(page, "ArrowDown", thumbnail(viewer, 2));
  await page.keyboard.press("Enter");
  await expectCurrent(viewer, 2);
  await expect(viewer.locator('.page-slot[data-page="1"]')).toBeInViewport();
  await expect(thumbnail(viewer, 2)).toBeFocused();
});
