import path from "node:path";
import type { Page } from "@playwright/test";

export async function mountHwpEditor(page: Page, locale: "ko" | "en") {
  await page.goto("/");
  // The React demo imports the viewer-only entry point. Load the standalone editor via Vite.
  const modulePath = path.resolve("packages/ui/dist/components/hwp-editor.js");
  await page.evaluate(
    async ({ locale, url }) => {
      if (!customElements.get("vellum-hwp-editor")) await import(url);
      const editor = document.createElement("vellum-hwp-editor");
      editor.setAttribute("locale", locale);
      editor.id = "hwp-editor-test";
      document.body.prepend(editor);
    },
    { locale, url: `/@fs/${modulePath}` },
  );
  return page.locator("#hwp-editor-test");
}
