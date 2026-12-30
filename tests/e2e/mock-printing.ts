import type { Page } from "@playwright/test";

export interface PrintSnapshot {
  inFrame: boolean;
  title: string;
  pageCount: number;
  sources: string[];
  renderedPages: number;
}

/**
 * Intercept native print only. The real iframe, page rendering and title remain intact.
 * Like a native print, it ends with `afterprint`, on which the viewer removes the frame and
 * revokes its image URLs. `sources` therefore holds copies that stay readable.
 */
export async function mockPrinting(page: Page) {
  await page.addInitScript(() => {
    const copyImage = (img: HTMLImageElement) => {
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      canvas.getContext("2d")?.drawImage(img, 0, 0);
      return canvas.toDataURL("image/png");
    };
    const stub = (target: Window) => {
      target.print = () => {
        const doc = target.document;
        const images = doc.querySelectorAll<HTMLImageElement>(".print-page img");
        const detail: PrintSnapshot = {
          inFrame: target !== window.top,
          title: doc.title,
          pageCount: doc.querySelectorAll(".print-page").length,
          sources: Array.from(images, copyImage),
          renderedPages: Array.from(images).filter(
            (img) => img.complete && img.naturalWidth > 0 && img.naturalHeight > 0,
          ).length,
        };
        window.top?.dispatchEvent(new CustomEvent("test-print", { detail }));
        target.dispatchEvent(new Event("afterprint"));
      };
    };
    stub(window);
    // The controller obtains a new about:blank frame synchronously. Replace
    // print() on the first lookup, before it can launch a native dialog.
    const descriptor = Object.getOwnPropertyDescriptor(
      HTMLIFrameElement.prototype,
      "contentWindow",
    );
    const getWindow = descriptor?.get;
    if (!getWindow) throw new Error("Missing iframe window accessor");
    Object.defineProperty(HTMLIFrameElement.prototype, "contentWindow", {
      ...descriptor,
      get(this: HTMLIFrameElement) {
        const frame = getWindow.call(this);
        if (frame && this.getAttribute("aria-hidden") === "true") stub(frame);
        return frame;
      },
    });
  });
}
