# Form Builder JSON Import Preview Integration (#1241)

Host applications can preview and validate incoming form design JSON before replacing the active draft in `FormBuilderController` or `<vellum-form-builder>`.

The preview object intentionally contains **only** diff counts (`added`, `changed`, `removed`, `unchanged`, `totalIncoming`) and machine-readable validation issue codes (`issueCodes`, `issues`). It never exposes field names, values, options, export values, or raw JSON.

## Headless Controller Example (`@vellum-sdk/core`)

```ts
import { FormBuilderController } from "@vellum-sdk/core";

const controller = new FormBuilderController();

async function importFormDesign(jsonText: string, pageCount: number) {
  const preview = controller.previewImportJson(jsonText, pageCount);

  if (!preview.ok) {
    // Existing draft and subscribers remain unchanged.
    console.warn("Validation failed:", preview.issueCodes);
    return;
  }

  const confirmed = await showHostDialog({
    title: "Confirm form import",
    message: `Added ${preview.counts.added}, changed ${preview.counts.changed}, removed ${preview.counts.removed}.`,
  });

  if (!confirmed) {
    controller.cancelImportPreview(preview);
    return;
  }

  const result = controller.applyImportPreview(preview);
  if (!result.applied && result.reason === "stale_preview") {
    // Draft changed during review — re-run preview and ask for fresh confirmation.
    console.info("Draft changed while reviewing; please review again.");
  }
}
```

## Web Component Example (`@vellum-sdk/ui`)

```ts
const builder = document.querySelector("vellum-form-builder");

const result = await builder.requestImportJson(jsonText, triggerButton, pageCount);
if (result.applied) {
  console.log("Applied fields:", result.drafts.length);
}
```
