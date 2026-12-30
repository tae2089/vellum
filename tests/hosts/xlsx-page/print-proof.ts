import { expect, type Page } from "@playwright/test";

/** Display the actual iframe's print bitmaps at thumbnail size, instead of opening a native dialog. */
export async function showPrintProof(p: Page, bitmapWidth = 200) {
  await p.addInitScript((width) => {
    function paperOf(frame: Window, image: HTMLImageElement) {
      const pageStyle = image.parentElement && frame.getComputedStyle(image.parentElement);
      const pageName = pageStyle?.getPropertyValue("page");
      const styleText = frame.document.querySelector("style")?.textContent ?? "";
      return (
        styleText.match(new RegExp(`@page ${pageName}\\s*\\{\\s*size:\\s*([^;]+);`))?.[1] ?? ""
      );
    }
    const descriptor = Object.getOwnPropertyDescriptor(
      HTMLIFrameElement.prototype,
      "contentWindow",
    );
    const getWindow = descriptor?.get;
    if (!getWindow) throw new Error("Missing frame accessor");
    Object.defineProperty(HTMLIFrameElement.prototype, "contentWindow", {
      ...descriptor,
      get(this: HTMLIFrameElement) {
        const frame = getWindow.call(this) as Window | null;
        if (frame && this.getAttribute("aria-hidden") === "true") {
          frame.print = () => {
            document.querySelector(".print-proof")?.remove();
            const proof = document.createElement("section");
            proof.className = "print-proof";
            proof.style.cssText =
              "position:fixed;inset:45px 12% 18px;z-index:99999;overflow:auto;background:#eef2f5;padding:16px;border:1px solid #8293a3;display:grid;grid-template-columns:repeat(4, 1fr);align-items:start;gap:12px";
            const title = document.createElement("strong");
            title.textContent = "Print-ready pages";
            title.style.gridColumn = "1 / -1";
            proof.append(title);
            for (const img of frame.document.querySelectorAll<HTMLImageElement>(
              ".print-page img",
            )) {
              const canvas = document.createElement("canvas");
              canvas.width = width;
              canvas.height = Math.max(
                1,
                Math.round((img.naturalHeight * width) / img.naturalWidth),
              );
              canvas.dataset.orientation = img
                .closest(".landscape, .portrait")
                ?.classList.contains("landscape")
                ? "landscape"
                : img.closest(".portrait")
                  ? "portrait"
                  : "printer-default";
              canvas.dataset.paper = paperOf(frame, img);
              canvas.dataset.sourceWidth = String(img.naturalWidth);
              canvas.dataset.sourceHeight = String(img.naturalHeight);
              canvas.style.cssText = "width:100%;max-width:200px;border:1px solid #8899aa";
              canvas.getContext("2d")?.drawImage(img, 0, 0, canvas.width, canvas.height);
              proof.appendChild(canvas);
            }
            document.body.appendChild(proof);
          };
        }
        return frame;
      },
    });
  }, bitmapWidth);
}

export async function printFromToolbar(p: Page) {
  await p.locator('[data-action="print"]').click();
  const confirm = p.getByRole("button", { name: "Start print" });
  const pages = p.locator(".print-proof canvas");
  await expect(confirm.or(pages.first())).toBeVisible({ timeout: 20_000 });
  if (await confirm.isVisible()) await confirm.click();
  await expect(pages.first()).toBeVisible({ timeout: 20_000 });
  return pages;
}
