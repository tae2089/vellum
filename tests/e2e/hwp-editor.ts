import type { Page } from "@playwright/test";
import { loadDemoComponents } from "./load-demo-components";

export async function mountHwpEditor(page: Page, locale: "ko" | "en") {
  await page.goto("/");
  await loadDemoComponents(page, "vellum-hwp-editor");
  await page.evaluate((locale) => {
    const editor = document.createElement("vellum-hwp-editor");
    editor.setAttribute("locale", locale);
    editor.id = "hwp-editor-test";
    document.body.prepend(editor);
  }, locale);
  return page.locator("#hwp-editor-test");
}
