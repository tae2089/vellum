import { expect, type Page } from "@playwright/test";

interface OfficeProbe {
  init: { base: string; loaded: boolean | null }[];
  overlaySeen: boolean;
}

type ObservedWindow = typeof window & { officeProbe: OfficeProbe };

const network = new WeakMap<Page, { assets: Set<string>; failures: string[] }>();

/** Install before navigation so even a fast Worker reply or transient Vite overlay is observed. */
export async function observeOfficeWasm(page: Page): Promise<void> {
  const assets = new Set<string>();
  const failures: string[] = [];
  network.set(page, { assets, failures });
  page.on("response", (response) => {
    const url = new URL(response.url());
    const asset = /\/vellum_core\.(mjs|wasm)$/.test(url.pathname);
    const status = response.status();
    if (status >= 500 || (asset && !response.ok() && status !== 304)) {
      failures.push(`${status} ${url.pathname.split("/").pop()}`);
    } else if (asset) {
      assets.add(url.origin + url.pathname);
    }
  });

  await page.addInitScript(() => {
    const probe: OfficeProbe = { init: [], overlaySeen: false };
    (window as ObservedWindow).officeProbe = probe;
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node instanceof Element && node.localName === "vite-error-overlay") {
            probe.overlaySeen = true;
            observer.disconnect();
            return;
          }
        }
      }
    });
    observer.observe(document, { childList: true, subtree: true });

    // Listen on the real Worker that receives init-wasm. Forward the exact arguments,
    // including transfer lists, and never replace a URL, a response or a Worker.
    Worker.prototype.postMessage = new Proxy(Worker.prototype.postMessage, {
      apply(send, worker: Worker, args) {
        const request = args[0];
        if (request?.kind === "init-wasm") {
          const { id, wasmBaseUrl } = request;
          const init: OfficeProbe["init"][number] = {
            base: new URL(wasmBaseUrl, location.href).href,
            loaded: null,
          };
          probe.init.push(init);
          const receive = ({ data }: MessageEvent) => {
            if (data?.id !== id) return;
            init.loaded = data.ok === true && data.kind === "init-wasm" && data.loaded === true;
            worker.removeEventListener("message", receive);
          };
          worker.addEventListener("message", receive);
        }
        return Reflect.apply(send, worker, args);
      },
    });
  });
}

export async function expectOfficeWasm(page: Page): Promise<void> {
  const responses = network.get(page);
  if (!responses) throw new Error("Call observeOfficeWasm before navigation");
  const read = () => page.evaluate(() => (window as ObservedWindow).officeProbe);
  // The Office client currently selects its non-module-worker path on WebKit.
  if (page.context().browser()?.browserType().name() !== "webkit") {
    await expect
      .poll(async () => (await read()).init.map((entry) => entry.loaded), {
        message: "Office Worker must finish init-wasm without falling back",
        timeout: 15_000,
      })
      .toEqual([true]);
    const [{ base }] = (await read()).init;
    for (const file of ["vellum_core.mjs", "vellum_core.wasm"]) {
      expect(responses.assets, `Missing Office Worker response for ${file}`).toContain(
        `${base}/${file}`,
      );
    }
  }
  expect(responses.failures).toEqual([]);
  expect((await read()).overlaySeen).toBe(false);
  await expect(page.locator("vite-error-overlay")).toHaveCount(0);
}
