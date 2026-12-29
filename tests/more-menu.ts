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
