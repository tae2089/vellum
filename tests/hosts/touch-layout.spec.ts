import { expect, type Page, test } from "@playwright/test";
import { annotate, openMore, openTool, pressMore } from "../more-menu";
import { button, openFile, sample } from "./edit-fixture";

const KEYBOARD = 340;

/** Playwright has no on-screen keyboard: shrink what the page reports as visible, as phones do. */
async function showKeyboard(p: Page, height = KEYBOARD, scale = 1) {
  await p.evaluate(
    ([h, zoom]) => {
      const view = window.visualViewport as VisualViewport;
      const seen = (innerHeight - h) / zoom;
      Object.defineProperty(view, "height", { configurable: true, get: () => seen });
      Object.defineProperty(view, "scale", { configurable: true, get: () => zoom });
      view.dispatchEvent(new Event("resize"));
    },
    [height, scale],
  );
}

const bottom = async (p: Page, selector: string) => {
  const box = await p.locator(selector).first().boundingBox();
  return (box?.y ?? Number.NaN) + (box?.height ?? Number.NaN);
};

/** Names and sizes of what can be pressed but is under 44px, also inside the panels and dialogs. */
const smallTargets = (p: Page) =>
  p.locator("vellum-viewer").evaluate((viewer) => {
    const targets =
      "button, select, summary, input:not([type=checkbox], [type=radio], [type=range], [type=file]), label:has(input)";
    const find = (root: ShadowRoot | null): HTMLElement[] => [
      ...(root?.querySelectorAll<HTMLElement>(targets) ?? []),
      ...[...(root?.querySelectorAll("*") ?? [])].flatMap((el) => find(el.shadowRoot)),
    ];
    return find(viewer.shadowRoot)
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

    test("the tools and their dialogs are as easy to press #4020", async ({ page: p }) => {
      await openFile(p, sample);
      for (const tool of ["layers", "attachments", "measurements", "diff", "security"] as const) {
        await openTool(p, tool);
        await expect(p.locator(".hub-drawer")).toHaveAttribute("data-active-tool", tool);
        await p.waitForTimeout(250);
        expect.soft(await smallTargets(p), tool).toEqual([]);
        const drawer = await p.locator(".hub-drawer").boundingBox();
        expect
          .soft((drawer?.y ?? 0) + (drawer?.height ?? 0), `${tool} below`)
          .toBeCloseTo(await bottom(p, ".body"), 0);
      }
    });

    test("the text of a dialog is large enough not to be zoomed #4020", async ({ page: p }) => {
      await openFile(p, sample);
      await pressMore(p, "add-watermark");
      const fields = p.locator(".watermark-dialog").locator("textarea, input[type=text], select");
      await expect(fields.first()).toBeVisible();
      for (const field of await fields.all())
        expect(await field.evaluate((el) => getComputedStyle(el).fontSize)).toBe("16px");
      expect.soft(await smallTargets(p)).toEqual([]);
    });

    test("the password field stays above the keyboard and is not zoomed #4020", async ({
      page: p,
    }) => {
      await p.goto("/");
      await p.locator("#file-picker").setInputFiles("tests/fixtures/encrypted-sample.pdf");
      const field = p.locator(".password-input");
      await field.focus();
      // iOS zooms the page for a field with smaller text.
      expect(await field.evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize))).toBe(
        16,
      );
      expect.soft(await smallTargets(p)).toEqual([]);
      await showKeyboard(p);
      await expect
        .poll(() => bottom(p, "vellum-password-modal .password-dialog"))
        .toBeLessThanOrEqual(height - KEYBOARD);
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

  test("a page zoomed by hand still stays above the keyboard #4020", async ({ page: p }) => {
    await openFile(p, sample);
    const padding = () =>
      p
        .locator("vellum-viewer")
        .evaluate((el) => Number.parseFloat(getComputedStyle(el).paddingBottom));
    await button(p, "Search").tap();
    await p.locator(".search-input").focus();
    // Zoom alone also shows less of the page.
    await showKeyboard(p, 0, 1.5);
    await p.waitForTimeout(100);
    expect(await padding()).toBe(0);
    await showKeyboard(p, KEYBOARD, 1.5);
    await expect.poll(padding).toBeGreaterThan(200);
  });

  test("the tools stay below the page from right to left #4020", async ({ page: p }) => {
    await openFile(p, sample);
    await p.locator("vellum-viewer").evaluate((el) => el.setAttribute("dir", "rtl"));
    await annotate(p);
    const stage = await p.locator(".stage").boundingBox();
    expect(stage?.width).toBe(390);
    const tools = await p.locator('[data-action="toggle-comments"]').boundingBox();
    expect(tools?.y).toBeGreaterThanOrEqual((stage?.y ?? 0) + (stage?.height ?? 0) - 1);
  });
});
