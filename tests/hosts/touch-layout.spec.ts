import { expect, type Page, test } from "@playwright/test";
import { annotate, openMore } from "../more-menu";
import { button, openFile, sample } from "./edit-fixture";

const KEYBOARD = 340;

/** Playwright has no on-screen keyboard: shrink what the page reports as visible, as phones do. */
async function showKeyboard(p: Page, height = KEYBOARD) {
  await p.evaluate((h) => {
    const view = window.visualViewport as VisualViewport;
    Object.defineProperty(view, "height", { configurable: true, get: () => innerHeight - h });
    view.dispatchEvent(new Event("resize"));
  }, height);
}

const bottom = async (p: Page, selector: string) => {
  const box = await p.locator(selector).first().boundingBox();
  return (box?.y ?? Number.NaN) + (box?.height ?? Number.NaN);
};

/** Names and sizes of what can be pressed but is under 44px in one direction. */
const smallTargets = (p: Page) =>
  p.locator("vellum-viewer").evaluate((viewer) => {
    const targets =
      "button, select, summary, input:not([type=checkbox], [type=radio], [type=file]), label:has(input)";
    return [...(viewer.shadowRoot?.querySelectorAll<HTMLElement>(targets) ?? [])]
      .filter((el) => el.checkVisibility({ visibilityProperty: true }) && !el.closest(".page-slot"))
      .map((el) => ({ el, box: el.getBoundingClientRect() }))
      .filter(({ box }) => box.width > 1 && (box.height < 43.5 || box.width < 43.5))
      .map(({ el, box }) => {
        const name = el.ariaLabel ?? el.textContent?.trim() ?? el.className;
        return `${name} ${Math.round(box.width)}x${Math.round(box.height)}`;
      });
  });

for (const [name, width, height] of [
  ["phone", 390, 844],
  ["upright tablet", 820, 1180],
] as const) {
  test.describe(`on a ${name}`, () => {
    test.use({ viewport: { width, height }, hasTouch: true, isMobile: true });
    test.skip(({ browserName }) => browserName === "firefox", "Firefox has no mobile emulation");

    test("everything to press is at least 44px #4020", async ({ page: p }) => {
      await openFile(p, sample);
      if (!(await p.locator(".sidebar").isVisible())) await button(p, "Show Panel").tap();
      await expect(p.locator(".thumb-action-btn").first()).toBeVisible();
      expect.soft(await smallTargets(p), "page list").toEqual([]);
      const list = await p.locator(".sidebar-content").boundingBox();
      for (const action of await p
        .locator(".thumb-item")
        .first()
        .locator(".thumb-action-btn")
        .all()) {
        const box = await action.boundingBox();
        expect(box?.x).toBeGreaterThanOrEqual(list?.x ?? 0);
        expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(
          (list?.x ?? 0) + (list?.width ?? 0),
        );
      }
      await button(p, "Hide Panel").tap();
      await button(p, "Search").tap();
      await expect(p.locator(".search-input")).toBeVisible();
      expect.soft(await smallTargets(p), "search").toEqual([]);
      await annotate(p);
      if (!(await p.locator(".comments-panel").isVisible()))
        await p.locator('[data-action="toggle-comments"]').tap();
      await expect(p.locator(".comments-panel")).toBeVisible();
      expect.soft(await smallTargets(p), "comments").toEqual([]);
      await openMore(p);
      expect.soft(await smallTargets(p), "menu").toEqual([]);
    });

    test("comments come up from below #4020", async ({ page: p }) => {
      await openFile(p, sample);
      await annotate(p);
      const panel = p.locator(".comments-panel");
      if (!(await panel.isVisible())) await p.locator('[data-action="toggle-comments"]').tap();
      const box = await panel.boundingBox();
      const body = await p.locator(".body").boundingBox();
      const stage = await p.locator(".stage").boundingBox();
      expect(box?.width).toBeGreaterThanOrEqual((stage?.width ?? Number.NaN) - 1);
      expect(box?.y).toBeGreaterThan((body?.y ?? 0) + (body?.height ?? 0) * 0.3);
    });

    test("the on-screen keyboard does not cover a focused field #4020", async ({ page: p }) => {
      await openFile(p, sample);
      await button(p, "Search").tap();
      const input = p.locator(".search-input");
      await input.focus();
      const before = await bottom(p, "vellum-viewer .body");
      await showKeyboard(p);
      await expect.poll(() => bottom(p, "vellum-viewer .body")).toBeLessThan(before);
      expect(await bottom(p, ".search-input")).toBeLessThanOrEqual(height - KEYBOARD);
      expect(await bottom(p, ".viewer-dock")).toBeLessThanOrEqual(height - KEYBOARD);

      await annotate(p);
      if (!(await p.locator(".comments-panel").isVisible()))
        await p.locator('[data-action="toggle-comments"]').tap();
      await p.locator(".review-filter-input").focus();
      await expect
        .poll(() => bottom(p, ".review-filter-input"))
        .toBeLessThanOrEqual(height - KEYBOARD);

      // Closing the keyboard gives the room back, also when the field keeps the focus.
      await showKeyboard(p, 0);
      await expect
        .poll(() => p.locator("vellum-viewer").evaluate((el) => getComputedStyle(el).paddingBottom))
        .toBe("0px");
    });
  });
}

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("the page list and the search come from below #4020", async ({ page: p }) => {
    await openFile(p, sample);
    await button(p, "Show Panel").tap();
    const list = await p.locator(".sidebar").boundingBox();
    const body = await p.locator(".body").boundingBox();
    expect(list?.width).toBe(390);
    expect(list?.y).toBeGreaterThan((body?.y ?? 0) + (body?.height ?? 0) * 0.3);
    expect(await bottom(p, ".sidebar")).toBeCloseTo(await bottom(p, ".body"), 0);
    await button(p, "Hide Panel").tap();

    await button(p, "Search").tap();
    const search = await p.locator(".search-bar").boundingBox();
    const bar = await p.locator(".phone-bar").boundingBox();
    expect(search?.y).toBeGreaterThanOrEqual((await bottom(p, ".body")) - 1);
    expect((search?.y ?? 0) + (search?.height ?? 0)).toBeLessThanOrEqual((bar?.y ?? 0) + 1);
  });

  test("the empty page list does not cover the start screen #4020", async ({ page: p }) => {
    await p.goto("/");
    const start = p.locator(".start-state");
    await start.locator("button").first().tap({ trial: true, timeout: 5000 });
    await expect(p.locator(".sidebar")).toBeHidden();
    await expect(button(p, "Hide Panel")).toBeHidden();
  });

  test("a window smaller for another reason leaves the viewer alone #4020", async ({ page: p }) => {
    await openFile(p, sample);
    const padding = () =>
      p.locator("vellum-viewer").evaluate((el) => getComputedStyle(el).paddingBottom);
    // No field has the focus, so this is a keyboard for something outside the viewer.
    await showKeyboard(p);
    await p.waitForTimeout(100);
    expect(await padding()).toBe("0px");
    // A browser bar takes a little room; that is no keyboard.
    await button(p, "Search").tap();
    await p.locator(".search-input").focus();
    await showKeyboard(p, 60);
    await p.waitForTimeout(100);
    expect(await padding()).toBe("0px");
  });
});
