import path from "node:path";
import type { Page } from "@playwright/test";

// The demo ships the viewer-only entry point. Exercise optional components through
// their individual built modules without eagerly registering them in either demo.
const components = {
  "vellum-encryption-dialog": "encryption-dialog",
  "vellum-password-modal": "password-modal",
  "vellum-signer-workflow-panel": "signer-workflow-panel",
  "vellum-workspace": "vellum-workspace",
  "vellum-diff-viewer": "vellum-diff-viewer",
  "vellum-layer-panel": "layer-panel",
  "vellum-attachment-panel": "attachment-panel",
  "vellum-measurement-layer": "measurement-layer",
  "vellum-form-builder": "form-builder",
  "vellum-content-edit-overlay": "content-edit-overlay",
  "vellum-docx-editor-overlay": "docx-editor-overlay",
  "vellum-docx-review-bar": "docx-review-bar",
  "vellum-hwp-editor": "hwp-editor",
};

export async function loadDemoComponents(page: Page, ...tags: (keyof typeof components)[]) {
  const modules = tags.map((tag) => {
    const file = path.resolve("packages/ui/dist/components", `${components[tag]}.js`);
    return { tag, url: `/@fs/${file.replaceAll(path.sep, "/")}` };
  });
  await page.evaluate(async (entries) => {
    for (const { tag, url } of entries) {
      if (!customElements.get(tag)) await import(url);
      if (!customElements.get(tag)) throw new Error(`Component did not register: ${tag}`);
    }
  }, modules);
}
