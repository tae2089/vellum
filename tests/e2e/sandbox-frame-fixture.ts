import { readFileSync } from "node:fs";
import path from "node:path";
import type { Frame, Page } from "@playwright/test";
import type { VellumSandboxedViewerElement } from "../../packages/ui/src/components/sandboxed-viewer.js";

const ui = `/@fs/${path.resolve("packages/ui/dist/index.js").replaceAll(path.sep, "/")}`;
export const hostOrigin = "http://localhost:5173";
export const frameOrigin = "http://localhost:5174";
export const frameUrl = `${frameOrigin}/embed.html`;

export async function openSandbox(page: Page, holdFrame = false) {
  const html = readFileSync("packages/ui/embed.html", "utf8")
    .replaceAll("https://app.example.com", hostOrigin)
    .replaceAll("@vellum-sdk/ui", ui);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const requests: string[] = [];
  await page.route(frameUrl, async (route) => {
    requests.push(route.request().url());
    if (holdFrame) await gate;
    await route.fulfill({
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cross-origin-resource-policy": "cross-origin",
        "cross-origin-embedder-policy": "require-corp",
        "cross-origin-opener-policy": "same-origin",
      },
      body: html,
    });
  });
  await page.goto("/");
  await page.evaluate(async (url) => {
    await import(url);
    await customElements.whenDefined("vellum-sandboxed-viewer");
  }, ui);
  return { requests, release };
}

interface SandboxOptions {
  pdf?: Buffer;
  save?: boolean;
  src?: string;
  origin?: string;
  timeout?: number;
}

export async function mountSandbox(page: Page, options: SandboxOptions = {}) {
  return page.evaluateHandle(
    ({ src, origin, pdf, save, timeout, api }) => {
      const host = document.createElement(
        "vellum-sandboxed-viewer",
      ) as VellumSandboxedViewerElement;
      host.sandboxSrc = src;
      host.sandboxOrigin = origin;
      host.saveTimeoutMs = timeout;
      host.style.height = "100vh";
      const events: { type: string; requestId?: string; pageCount?: number; message?: string }[] =
        [];
      for (const event of ["sandbox-ready", "sandbox-document-loaded", "sandbox-error"]) {
        host.addEventListener(event, (e) => events.push((e as CustomEvent).detail));
      }

      // Attach rejection handlers immediately, even for synchronous configuration errors.
      const requestSave = () =>
        host.requestSaveDocument().then(
          (bytes) => ({ bytes, code: null }),
          (error) => ({ bytes: null, code: error.code as string }),
        );
      async function inspectSave(pending: ReturnType<typeof requestSave>) {
        const { bytes, code } = await pending;
        if (!bytes) throw new Error(`Sandbox save failed with ${code}`);
        const { VellumEngine }: typeof import("../../packages/ui/src/index.js") = await import(api);
        const engine = new VellumEngine({ assetsPath: "/vellum-assets" });
        try {
          const header = new TextDecoder().decode(bytes.subarray(0, 5));
          const info = await engine.load(bytes);
          const pages: string[] = [];
          for (let i = 0; i < info.pageCount; i++)
            pages.push((await engine.getPageText(i)).fullText);
          return { header, pages };
        } finally {
          engine.dispose();
        }
      }

      // Deliberately use the public methods in the append task, before Lit's first update.
      document.body.replaceChildren(host);
      const input = new Uint8Array(pdf);
      const loadId = input.length ? host.loadDocumentBytes(input, "project.pdf") : null;
      const pending = save ? requestSave() : null;
      return { host, input, loadId, pending, events, requestSave, inspectSave };
    },
    {
      src: options.src ?? frameUrl,
      origin: options.origin ?? frameOrigin,
      timeout: options.timeout ?? 15000,
      pdf: Array.from(options.pdf ?? []),
      save: options.save ?? false,
      api: ui,
    },
  );
}

export async function observeSandboxPrint(frame: Frame) {
  return frame.evaluateHandle(() => {
    const jobs: string[][] = [];
    function intercept(target: Window) {
      target.print = () => {
        const pages = target.document.querySelectorAll<HTMLImageElement>(".print-page img");
        jobs.push(Array.from(pages, (image) => image.src));
      };
    }
    intercept(window);
    // The real print controller synchronously writes to a new about:blank frame.
    // Replace only native print(), keeping the controller and rendered images intact.
    const descriptor = Object.getOwnPropertyDescriptor(
      HTMLIFrameElement.prototype,
      "contentWindow",
    );
    const original = descriptor?.get;
    if (!original) throw new Error("No iframe contentWindow accessor");
    Object.defineProperty(HTMLIFrameElement.prototype, "contentWindow", {
      ...descriptor,
      get(this: HTMLIFrameElement) {
        const child = original.call(this);
        if (child && this.getAttribute("aria-hidden") === "true") intercept(child);
        return child;
      },
    });

    async function inspect() {
      const urls = jobs[0] ?? [];
      const pages = [];
      for (const url of urls) {
        const { type } = await (await fetch(url)).blob();
        const image = new Image();
        image.src = url;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 1;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("No print inspection context");
        const { naturalWidth: width, naturalHeight: height } = image;
        // Color of the large blue panel in the synthetic first edition.
        ctx.drawImage(image, Math.floor(width * 0.8), Math.floor(height * 0.68), 1, 1, 0, 0, 1, 1);
        const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
        pages.push({
          png: type === "image/png",
          width,
          height,
          blue: r < 90 && g > 50 && b > 120 && a === 255,
        });
      }
      return { pages, distinct: new Set(urls).size };
    }
    return { jobs, inspect };
  });
}
