import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { VellumEngine } from "../../packages/core/src/engine.js";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { expectOfficeWasm, observeOfficeWasm } from "./office-worker-probe";

const deniedOrigin = "https://office-assets.invalid";
const samples: {
  file: string;
  heading: string;
  query: string;
  includeModuleHash?: boolean;
  rejected: Record<string, string>;
}[] = [
  {
    file: "rich-korean-sample.docx",
    heading: "Vellum DOCX 기술 보고서",
    query: "2026-12-24",
    includeModuleHash: true,
    rejected: { "vellum_core.mjs": "0".repeat(64) },
  },
  {
    file: "korean-sample.pptx",
    heading: "Vellum PPTX 발표 자료",
    query: "완료 2026-12",
    rejected: { "vellum_core.wasm": "0".repeat(64) },
  },
  {
    file: "korean-sample.xlsx",
    heading: "2026년 Vellum 매출 요약표",
    query: "상세 검증 코드 2026-12",
    rejected: { "vellum_core.wasm": "" },
  },
];

async function assetHash(file: string) {
  const bytes = await readFile(path.resolve("packages/core/assets/wasm", file));
  return createHash("sha256").update(bytes).digest("hex");
}

async function observeRequests(page: Page) {
  const denied: string[] = [];
  const assets: string[] = [];
  await page.context().route(`${deniedOrigin}/**`, (route) => {
    denied.push(route.request().url());
    return route.abort();
  });
  page.context().on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/vellum-assets/wasm/")) assets.push(url.pathname);
  });
  await observeOfficeWasm(page);
  await page.goto("/");
  await expect(page.locator("vellum-viewer")).toBeVisible();
  // The shared probe checks the response. Retain the original URL string here so a
  // relative path in the outgoing message cannot pass via URL normalization.
  const messages = await page.evaluateHandle(() => {
    const init: { wasmBaseUrl: string; assetIntegrity?: Record<string, string> }[] = [];
    const tasks: string[] = [];
    Worker.prototype.postMessage = new Proxy(Worker.prototype.postMessage, {
      apply(send, worker: Worker, args) {
        const request = args[0];
        if (request?.kind) tasks.push(request.kind);
        if (request?.kind === "init-wasm") {
          const { wasmBaseUrl, assetIntegrity } = request;
          init.push({ wasmBaseUrl, assetIntegrity });
          // Keep the test local even if a policy regression sends an unexpected origin.
          if (new URL(wasmBaseUrl, location.href).origin !== location.origin) {
            throw new Error("Only local test assets may be loaded");
          }
        }
        return Reflect.apply(send, worker, args);
      },
    });
    return { init, tasks };
  });
  return { denied, assets, messages };
}

for (const sample of samples) {
  test(`${sample.file} checks the Office asset origin and requires successful integrity verification (#1182, #1159)`, async ({
    page,
    browserName,
  }) => {
    const { denied, assets, messages } = await observeRequests(page);
    const viewer = page.locator("vellum-viewer");
    const data = await readFile(path.resolve("tests/fixtures", sample.file));
    const assetIntegrity: Record<string, string> = {
      "vellum_core.wasm": await assetHash("vellum_core.wasm"),
    };
    if (sample.includeModuleHash)
      assetIntegrity["vellum_core.mjs"] = await assetHash("vellum_core.mjs");

    const open = (assetsPath: string | undefined, integrity = assetIntegrity) =>
      viewer.evaluate(
        async (el, { assetsPath, assetIntegrity, name, bytes, query }) => {
          // Instantiate the same public engine as the demo with independent per-load options.
          const Engine = (el as VellumViewerElement).getEngine().constructor as typeof VellumEngine;
          const engine = new Engine({
            assetsPath,
            allowedAssetOrigins: [location.origin],
            assetIntegrity,
          });
          const source = new File([Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0))], name);
          try {
            const info = await engine.load(source);
            const canvas = document.createElement("canvas");
            await engine.renderPage(0, canvas, { devicePixelRatio: 1 });
            const pixels = canvas
              .getContext("2d")
              ?.getImageData(0, 0, canvas.width, canvas.height).data;
            let ink = 0;
            if (pixels) {
              for (let i = 0; i < pixels.length && ink < 20; i += 16) {
                if (pixels[i + 3] && pixels[i] < 230) ink++;
              }
            }
            const text = await engine.getPageText(0);
            const result = await engine.search(query);
            return {
              loaded: engine.getState().loaded,
              pages: info.pageCount,
              rendered: ink >= 20,
              text: text.fullText,
              matches: result.matches.map((match) => match.pageIndex),
            };
          } catch (error) {
            const state = engine.getState();
            return {
              code: (error as { code?: string }).code,
              loaded: state.loaded,
              errorCode: state.errorCode,
            };
          } finally {
            engine.dispose();
          }
        },
        {
          assetsPath,
          assetIntegrity: integrity,
          name: sample.file,
          bytes: data.toString("base64"),
          query: sample.query,
        },
      );

    try {
      expect(await open(`${deniedOrigin}/vellum-assets`)).toEqual({
        code: "WASM_LOAD_FAILED",
        errorCode: "WASM_LOAD_FAILED",
        loaded: false,
      });
      expect(await messages.jsonValue()).toEqual({ init: [], tasks: [] });
      expect(denied).toEqual([]);
      expect(assets).toEqual([]);

      expect(await open("./vellum-assets/")).toEqual({
        loaded: true,
        pages: 2,
        rendered: true,
        text: expect.stringContaining(sample.heading),
        matches: [1],
      });
      await expectOfficeWasm(page);
      const wasmBaseUrl = new URL("/vellum-assets/wasm", page.url()).href;
      if (browserName !== "webkit") {
        expect((await messages.jsonValue()).init).toEqual([{ wasmBaseUrl, assetIntegrity }]);
      } else {
        for (const file of Object.keys(assetIntegrity)) {
          expect(assets).toContain(`/vellum-assets/wasm/${file}`);
        }
      }

      // A verified session cannot satisfy another load with a different digest.
      // Omitting assetsPath here must still require the default runtime assets.
      const before = (await messages.jsonValue()).tasks.length;
      expect(await open(undefined, sample.rejected)).toEqual({
        code: "WASM_LOAD_FAILED",
        errorCode: "WASM_LOAD_FAILED",
        loaded: false,
      });
      const { tasks, init } = await messages.jsonValue();
      expect(tasks.slice(before)).toEqual(browserName === "webkit" ? [] : ["init-wasm"]);
      if (browserName !== "webkit") {
        expect(init.at(-1)).toEqual({ wasmBaseUrl, assetIntegrity: sample.rejected });
      }
      expect(denied).toEqual([]);
    } finally {
      await messages.dispose();
    }
  });
}
