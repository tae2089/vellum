import type { Locator, Page } from "@playwright/test";

/** Opens the viewer's More menu, where the actions people need now and then are. */
export async function openMore(viewer: Page | Locator) {
  await viewer.locator('[data-action="more"]').click();
}

export async function pressFlatten(viewer: Page | Locator) {
  await openMore(viewer);
  await viewer.locator('[data-action="flatten-pdf"]').click();
}

/** The menu stays open after a theme is chosen, so it is closed again here. */
export async function chooseTheme(
  viewer: Page | Locator,
  theme: "light" | "dark" | "high-contrast",
) {
  await openMore(viewer);
  await viewer.locator(`[data-theme-option="${theme}"]`).click();
  await viewer.locator('[data-action="more"]').press("Escape");
}

/** Shows the annotation tools of the open PDF. On a phone the switch is in the bar below. */
export async function annotate(viewer: Page | Locator) {
  const mode = viewer.locator('[data-mode="annotate"]');
  await mode.waitFor({ state: "attached" });
  if (await mode.isVisible()) await mode.click();
  else await viewer.locator(".phone-bar .segmented button").last().click();
}

/** The comments of a PDF are beside the page in annotate mode, others are a tab of the panel. */
export async function openComments(viewer: Page | Locator) {
  if (!(await viewer.locator('[data-mode="annotate"]').count()))
    return viewer.locator("#sidebar-tab-comments").click();
  await annotate(viewer);
  const toggle = viewer.locator('[data-action="toggle-comments"]');
  if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
}

export type DocumentTool = "layers" | "attachments" | "measurements" | "diff" | "security";

export async function openTool(viewer: Page | Locator, tool: DocumentTool) {
  await pressMore(viewer, `tool-${tool}`);
}

export async function pressMore(viewer: Page | Locator, action: string) {
  await openMore(viewer);
  await viewer.locator(`[data-action="${action}"]`).click();
}
