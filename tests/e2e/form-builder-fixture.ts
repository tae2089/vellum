import type { Page } from "@playwright/test";
import type { VellumFormBuilderElement } from "../../packages/ui/src/components/form-builder.js";
import { loadDemoComponents } from "./load-demo-components";

export async function mountBuilder(page: Page, locale: "ko" | "en" = "en") {
  await page.goto("/");
  await loadDemoComponents(page, "vellum-form-builder");
  await page.evaluate((language) => {
    const el = document.createElement("vellum-form-builder") as VellumFormBuilderElement;
    el.locale = language;
    el.style.cssText = "width:min(460px, 95vw);margin:24px auto;";
    document.body.replaceChildren(el);
  }, locale);
  const builder = page.locator("vellum-form-builder");
  const dialog = builder.locator('dialog[data-action="confirm-dialog"]');
  return { builder, dialog };
}
