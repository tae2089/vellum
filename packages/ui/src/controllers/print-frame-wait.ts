function waitForImage(img: HTMLImageElement, signal?: AbortSignal): Promise<void> {
  if (typeof img.decode === "function") return img.decode().catch(() => {});
  if (img.complete) return Promise.resolve();
  return new Promise<void>((res) => {
    const done = () => {
      signal?.removeEventListener("abort", done);
      res();
    };
    img.addEventListener("load", done, { once: true });
    img.addEventListener("error", done, { once: true });
    signal?.addEventListener("abort", done, { once: true });
  });
}

/** Waits for print iframe images using `img.decode()` with AbortSignal and scaled timeout. */
export async function waitForFrameImages(frameDoc: Document, signal?: AbortSignal): Promise<void> {
  if (typeof frameDoc.querySelectorAll !== "function" || signal?.aborted) return;
  const imgs = Array.from(frameDoc.querySelectorAll("img"));
  if (imgs.length === 0) return;
  const timeoutMs = Math.min(15_000, Math.max(1500, imgs.length * 250));
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  await Promise.race([
    Promise.all(imgs.map((img) => waitForImage(img, signal))),
    new Promise<void>((res) => {
      timer = setTimeout(res, timeoutMs);
      onAbort = () => res();
      signal?.addEventListener("abort", onAbort, { once: true });
    }),
  ]);
  clearTimeout(timer);
  if (onAbort) signal?.removeEventListener("abort", onAbort);
}
