import type { Locator } from "@playwright/test";

/** A previous document can keep the same page count visible during a replacement. */
export async function replaceDocument(
  viewer: Locator,
  file: Parameters<Locator["setInputFiles"]>[0],
): Promise<void> {
  // Install the listener before opening the file, even for fast local loads.
  const signal = await viewer.evaluateHandle((host) => ({
    loaded: new Promise<void>((resolve) => {
      host.addEventListener("document-load", () => resolve(), { once: true });
    }),
  }));
  try {
    await viewer.locator("#file-picker").setInputFiles(file);
    await signal.evaluate(({ loaded }) => loaded);
  } finally {
    await signal.dispose();
  }
}
