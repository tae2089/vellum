/** Paths served by the Go side of the app (native.go). */
const SAVE_PATH = "/native/save";
const OPEN_LINK_PATH = "/native/open-link";

/**
 * The macOS web view ignores `<a download>`, so a download would silently do
 * nothing. Hand the bytes to the app, which shows the system save dialog.
 */
export function saveDownloads(): void {
  document.addEventListener("click", (event) => {
    const link = event.target;
    if (!(link instanceof HTMLAnchorElement) || !link.download) return;
    if (!link.href.startsWith("blob:")) return;
    event.preventDefault();
    void save(link.href, link.download);
  });
}

async function save(url: string, fileName: string): Promise<void> {
  // WebKit drops Blob bodies on custom schemes, so send an ArrayBuffer.
  const body = await (await fetch(url)).arrayBuffer();
  await fetch(`${SAVE_PATH}?name=${encodeURIComponent(fileName)}`, { method: "POST", body });
}

/** Opens document links in the default browser instead of inside the app. */
export function openExternalLinks(viewer: HTMLElement): void {
  viewer.addEventListener("vellum-external-link", (event) => {
    event.preventDefault();
    const { uri } = (event as CustomEvent<{ uri: string }>).detail;
    void fetch(OPEN_LINK_PATH, { method: "POST", body: uri });
  });
}
