import { expect, type Locator, test } from "@playwright/test";
import { openMore, pressFlatten } from "../more-menu";
import { button, evidence, openFile, sample } from "./edit-fixture";

/** Every control lies inside its bar unless the bar scrolls, and no two of them overlap. */
async function expectWhole(bar: Locator, scrolls = false) {
  await expect(bar).toBeInViewport({ ratio: 0.99 });
  const problems = await bar.evaluate((el, scrolls) => {
    const box = el.getBoundingClientRect();
    const controls = [...el.querySelectorAll("button, input, vellum-tools-hub")]
      .filter((c) => c.checkVisibility())
      .map((c) => ({
        name: c.getAttribute("aria-label") ?? c.textContent?.trim(),
        r: c.getBoundingClientRect(),
      }));
    const cut = controls.filter(
      ({ r }) => !scrolls && (r.left < box.left - 1 || r.right > box.right + 1),
    );
    const over = controls.filter(({ r }, i) =>
      controls.some(
        ({ r: o }, j) =>
          j > i &&
          r.left < o.right - 1 &&
          o.left < r.right - 1 &&
          r.top < o.bottom - 1 &&
          o.top < r.bottom - 1,
      ),
    );
    return [...cut, ...over].map(({ name }) => name);
  }, scrolls);
  expect(problems).toEqual([]);
}

test("the top bar keeps one line and the page bar shows every control #4011", async ({
  page: p,
}) => {
  await p.setViewportSize({ width: 1142, height: 900 });
  await openFile(p, sample);
  const top = p.locator(".toolbar");
  await expect(top.locator(".doc-title")).toHaveText("korean-sample.pdf");
  await expectWhole(top);
  expect((await top.boundingBox())?.height).toBeLessThanOrEqual(58);
  await expectWhole(p.locator(".viewer-dock"));
  await button(p, "Next").click();
  await expect(p.locator(".page-input")).toHaveValue("2");
  await button(p, "Facing").click();
  await expect(button(p, "Facing")).toHaveAttribute("aria-pressed", "true");
  await expect(p.locator(".viewport.view-facing")).toBeVisible();
  await evidence(p, 4011);
});

test("no control is hidden on a phone or in a split pane #4011", async ({ page: p }) => {
  await p.setViewportSize({ width: 390, height: 844 });
  await openFile(p, sample);
  // The panel lies over the page and must leave the page bar in reach.
  await button(p, "Show Panel").click();
  await expect(p.locator(".sidebar")).toBeVisible();
  await expectWhole(p.locator(".viewer-dock"));
  await button(p, "Next").click();
  await expect(p.locator(".page-input")).toHaveValue("2");
  await expectWhole(p.locator(".toolbar"), true);
  await p.setViewportSize({ width: 1280, height: 900 });
  await openFile(p, sample, true);
  await button(p, "Split View").click();
  await expect(button(p, "Page 1")).toHaveCount(2);
  for (const name of ["primary", "secondary"]) {
    const pane = p.locator(`[data-pane="${name}"]`);
    await expectWhole(pane.locator(".toolbar"));
    await expectWhole(pane.locator(".viewer-dock"));
  }
});

for (const width of [1280, 390]) {
  test(`the end of the last page scrolls clear of the page bar at ${width}px #4011`, async ({
    page: p,
  }) => {
    await p.setViewportSize({ width, height: 844 });
    await openFile(p, sample);
    await p.locator(".viewport").evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
    await expect
      .poll(async () => {
        const last = await p.locator(".page-slot").last().boundingBox();
        const bar = await p.locator(".viewer-dock").boundingBox();
        return last && bar ? last.y + last.height <= bar.y : false;
      })
      .toBe(true);
  });
}

test("the More menu works by keyboard and Escape closes only the menu #4011", async ({
  page: p,
}) => {
  await openFile(p, sample);
  await button(p, "Search").click();
  await expect(p.getByRole("search")).toBeVisible();
  const more = button(p, "More");
  await more.focus();
  await p.keyboard.press("Enter");
  await expect(button(p, "Flatten PDF")).toBeVisible();
  // WebKit can skip native buttons during sequential Tab navigation.
  await button(p, "Open File").focus();
  await p.keyboard.press("Escape");
  await expect(button(p, "Flatten PDF")).toBeHidden();
  await expect(more).toBeFocused();
  await expect(p.getByRole("search")).toBeVisible();
  await openMore(p);
  const viewer = p.locator("vellum-viewer");
  for (const [name, theme] of [
    ["High Contrast", "high-contrast"],
    ["Dark", "dark"],
    ["Light", "light"],
  ]) {
    await button(p, name).click();
    await expect(viewer).toHaveAttribute("theme", theme);
    await expect(button(p, name)).toHaveAttribute("aria-pressed", "true");
  }
  await p.keyboard.press("Escape");
  const download = p.waitForEvent("download");
  await pressFlatten(p);
  await download;
  await expect(button(p, "Flatten PDF")).toBeHidden();
});

test("disabledElements also hides what moved to the page bar and the menu #4011", async ({
  page: p,
}) => {
  await openFile(p, sample);
  await p.locator("vellum-viewer").evaluate((el) => {
    (el as HTMLElement & { disabledElements: string[] }).disabledElements = [
      "viewMode",
      "rotate",
      "openFile",
      "flatten",
      "theme",
    ];
  });
  await expect(p.locator("[data-view-mode]")).toHaveCount(0);
  await expect(button(p, "Rotate")).toHaveCount(0);
  for (const gone of [
    '[data-action="open-file"]',
    '[data-action="flatten-pdf"]',
    "[data-theme-option]",
  ]) {
    await expect(p.locator(gone)).toHaveCount(0);
  }
  await expect(button(p, "Next")).toBeVisible();
  await expect(button(p, "More")).toBeVisible();
});

test("--vellum-scale resizes the bars from the page around the viewer #4011", async ({
  page: p,
}) => {
  await p.setViewportSize({ width: 1440, height: 900 });
  await openFile(p, sample);
  const height = async (selector: string) => (await p.locator(selector).boundingBox())?.height ?? 0;
  const search = '[data-action="toggle-search"]';
  expect(await height(search)).toBe(36);
  expect(await height(".viewer-dock")).toBe(46);
  await p.evaluate(() => {
    // The root font size of the host page must not matter, unlike with rem.
    document.documentElement.style.fontSize = "10px";
    document.documentElement.style.setProperty("--vellum-scale", "1.25");
  });
  await expect.poll(() => height(search)).toBe(45);
  expect(await height(`${search} .icon`)).toBe(25);
  expect(await height(".toolbar")).toBeGreaterThanOrEqual(70);
  await expectWhole(p.locator(".toolbar"));
  await expectWhole(p.locator(".viewer-dock"));
  await button(p, "Fit Page").click();
  await expect
    .poll(async () => {
      const page = await p.locator(".page-slot").first().boundingBox();
      const bar = await p.locator(".viewer-dock").boundingBox();
      return page && bar ? page.y + page.height <= bar.y : false;
    })
    .toBe(true);
});

test("a workspace that masks titles keeps the file name out of both top bars #4011", async ({
  page: p,
}) => {
  await openFile(p, sample, true);
  const names = p.locator(".toolbar .doc-title");
  await expect(names).toHaveText("korean-sample.pdf");
  await p.locator("vellum-workspace").evaluate((el) => {
    (el as HTMLElement & { maskTitles: boolean }).maskTitles = true;
  });
  await button(p, "Split View").click();
  await expect(button(p, "Page 1")).toHaveCount(2);
  await expect(names).toHaveCount(0);
  for (const pane of await p.locator("vellum-viewer").all()) {
    await expect(pane.locator(".toolbar")).not.toContainText("korean-sample");
    await expect(pane.locator('.toolbar [title*="korean-sample"]')).toHaveCount(0);
  }
});

test("the More menu opens upward when the viewer ends at the bottom of the window #4021", async ({
  page: p,
}) => {
  await p.setViewportSize({ width: 1280, height: 700 });
  await openFile(p, sample);
  await p.locator("vellum-viewer").evaluate((el) => {
    const host = el as HTMLElement;
    host.style.cssText += "position:fixed;top:640px;left:0;width:100%;height:600px";
  });
  await openMore(p);
  await expect(button(p, "Light")).toBeInViewport({ ratio: 1 });
  await expect(button(p, "Open File")).toBeInViewport({ ratio: 1 });
});

test("the open More menu stays usable when the window gets lower #4031", async ({ page: p }) => {
  await p.setViewportSize({ width: 1280, height: 900 });
  await openFile(p, sample);
  await openMore(p);
  await p.setViewportSize({ width: 1280, height: 240 });
  const menu = p.locator(".menu-panel");
  await expect
    .poll(async () => {
      const box = await menu.boundingBox();
      return box ? box.y + box.height : Infinity;
    })
    .toBeLessThanOrEqual(240);
  await button(p, "High Contrast").click();
  await expect(p.locator("vellum-viewer")).toHaveAttribute("theme", "high-contrast");
});

test("moving the viewer with the More menu open stops following the window #4033", async ({
  page: p,
}) => {
  await p.setViewportSize({ width: 1280, height: 900 });
  await openFile(p, sample);
  await openMore(p);
  const menu = p.locator(".menu-panel");
  await p.locator("vellum-viewer").evaluate((el) => {
    const parent = el.parentElement as HTMLElement;
    const next = el.nextSibling;
    el.remove();
    parent.insertBefore(el, next);
  });
  await expect(menu).toBeHidden();
  const placed = await menu.getAttribute("style");
  await p.setViewportSize({ width: 1280, height: 500 });
  await p.evaluate(() => new Promise((done) => requestAnimationFrame(() => done(null))));
  expect(await menu.getAttribute("style")).toBe(placed);
  await openMore(p);
  await expect(button(p, "Open File")).toBeInViewport({ ratio: 1 });
});
