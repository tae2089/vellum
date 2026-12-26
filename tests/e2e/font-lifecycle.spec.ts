import path from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";
import type { VellumViewerElement } from "../../packages/ui/src/vellum-viewer.js";
import { buildKoreanTestFont, buildLatinTestFont, koreanFontText } from "./korean-font-fixture";
import { replaceDocument } from "./replace-document";

const core = path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/");
const family = "Vellum Sample";
const directory = "/font-lifecycle";
const file = "sample.ttf";
const manifest = {
  fontList: [{ id: "sample", family, file, weight: "400", style: "normal" }],
  matchPatterns: [],
};
const documentXml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body><w:p><w:r><w:rPr>
    <w:rFonts w:ascii="${family}" w:eastAsia="${family}"/><w:sz w:val="48"/>
  </w:rPr><w:t>${koreanFontText}</w:t></w:r></w:p></w:body></w:document>`;
const docx = {
  name: "two-viewers.docx",
  mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  buffer: Buffer.from(
    buildStoredZip([{ name: "word/document.xml", data: Buffer.from(documentXml) }]),
  ),
};

type Owner = "default" | "direct";
type Stage = "fetch" | "font-load";

async function setup(page: Page) {
  const requests: string[] = [];
  const font = buildKoreanTestFont();
  await page.context().route(`**${directory}/**`, (route) => {
    const url = new URL(route.request().url());
    requests.push(url.pathname);
    if (url.pathname.endsWith("/fonts.json")) return route.fulfill({ json: manifest });
    if (url.pathname.endsWith(`/${file}`)) {
      return route.fulfill({ contentType: "font/ttf", body: font });
    }
    return route.fulfill({ status: 404, body: "" });
  });
  await page.setViewportSize({ width: 1700, height: 860 });
  await page.goto("/?diagnostics=1");
  const viewers = page.locator("vellum-viewer");
  await expect(viewers).toHaveCount(2);
  const session = await page.evaluateHandle(
    async ({ url, family, directory, encoded }) => {
      const entry = performance
        .getEntriesByType("resource")
        .find((resource) =>
          new URL(resource.name).pathname.endsWith("/packages/core/dist/index.js"),
        );
      const api: typeof import("../../packages/core/src/index.js") = await import(
        entry?.name ?? url
      );
      const viewers = Array.from(document.querySelectorAll("vellum-viewer"));
      for (const [index, host] of viewers.entries()) {
        if (host.getEngine().constructor !== api.VellumEngine)
          throw new Error("Wrong core instance");
        host.customFontUrl = `${directory}/${index}`;
      }

      // The host owns a different face with identical CSS descriptors. Keep a
      // reference so the checks can distinguish it from every SDK registration.
      const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
      const hostFace = new FontFace(family, bytes.buffer, { style: "normal", weight: "400" });
      document.fonts.add(await hostFace.load());
      const added: FontFace[] = [];
      const removed: FontFace[] = [];
      // WebKit may collect and recreate the document.fonts wrapper between calls.
      const prototype = FontFaceSet.prototype;
      prototype.add = new Proxy(prototype.add, {
        apply(add, receiver, args) {
          const result = Reflect.apply(add, receiver, args);
          if (receiver === document.fonts) added.push(args[0]);
          return result;
        },
      });
      prototype.delete = new Proxy(prototype.delete, {
        apply(remove, receiver, args) {
          const result = Reflect.apply(remove, receiver, args);
          if (receiver === document.fonts) removed.push(args[0]);
          return result;
        },
      });
      const state = () => ({
        host: document.fonts.has(hostFace) && !removed.includes(hostFace),
        active: added.filter((f) => document.fonts.has(f) && f.status === "loaded").length,
        added: added.length,
        removed: removed.length,
      });
      const loaders = { default: api.defaultWebFontLoader, direct: new api.WebFontLoader() };
      const load = async (owner: Owner) => {
        const result = await loaders[owner].loadFontsForDocument([family], `${directory}/0`);
        if (result.loadedAssets.length !== 1 || !result.release) {
          throw new Error("Expected one releasable face");
        }
        return result.release.bind(result);
      };
      return { api, state, loaders, load };
    },
    { url: `/@fs/${core}`, family, directory, encoded: buildLatinTestFont().toString("base64") },
  );
  const state = () => session.evaluate((session) => session.state());
  const reset = (owner: Owner) => session.evaluate(({ loaders }, id) => loaders[id].reset(), owner);
  const load = async (owner: Owner = "direct") => {
    const callback = await session.evaluateHandle(({ load }, id) => load(id), owner);
    return () => callback.evaluate((release) => release());
  };
  return { session, requests, state, reset, load, first: viewers.first(), second: viewers.last() };
}

function counts(added: number, removed: number) {
  return { host: true, active: added - removed, added, removed };
}

async function clear(viewer: Locator) {
  await viewer.evaluate(async (element) => {
    const host = element as VellumViewerElement;
    host.clearDocument();
    await host.updateComplete;
  });
  await expect(viewer.locator(".empty-state")).toBeVisible();
}

async function expectOpen(viewer: Locator) {
  await expect(viewer.locator('.page-slot[data-page="0"] canvas')).toBeVisible();
  const text = await viewer.evaluate(async (host) =>
    (await (host as VellumViewerElement).getEngine().getPageText(0)).fullText.trim(),
  );
  expect(text).toBe(koreanFontText);
}

test("two viewers share a face across URLs and release only the SDK registration on last close (#1250)", async ({
  page,
}) => {
  const { first, second, requests, state, load, reset } = await setup(page);
  expect(await state()).toEqual(counts(0, 0));
  await Promise.all([replaceDocument(first, docx), replaceDocument(second, docx)]);
  await Promise.all([expectOpen(first), expectOpen(second)]);
  expect(requests).toContain(`${directory}/0/${file}`);
  expect(requests).toContain(`${directory}/1/${file}`);
  expect(await state()).toEqual(counts(1, 0));

  // The default loader may also have independent callers alongside active viewers.
  const stale = await load("default");
  await reset("default");
  await stale();
  expect(await state()).toEqual(counts(1, 0));
  await clear(first);
  await clear(first);
  await expectOpen(second);
  expect(await state()).toEqual(counts(1, 0));
  await clear(second);
  await clear(second);
  expect(await state()).toEqual(counts(1, 1));

  await replaceDocument(first, docx);
  await expectOpen(first);
  expect(await state()).toEqual(counts(2, 1));
  await clear(first);
  expect(await state()).toEqual(counts(2, 2));
});

test("clearing the first DOCX during FontFace.load prevents even a transient registration (#1250)", async ({
  page,
}) => {
  const { session, first, state } = await setup(page);
  const result = await session.evaluate(
    async ({ state }, { name, type, encoded }) => {
      const viewer = document.querySelector("vellum-viewer");
      if (!viewer) throw new Error("Missing viewer");
      const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
      const file = new File([bytes], name, { type });
      let loaded = 0;
      const onLoad = () => loaded++;
      viewer.addEventListener("document-load", onLoad);
      let entered!: () => void;
      let resume!: () => void;
      const waiting = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        resume = resolve;
      });
      const nativeLoad = FontFace.prototype.load;
      FontFace.prototype.load = async function (this: FontFace) {
        const face = await nativeLoad.call(this);
        entered();
        await gate;
        return face;
      };
      try {
        const pending = viewer.loadDocument(file);
        const paused = await Promise.race([waiting.then(() => true), pending.then(() => false)]);
        if (!paused) throw new Error("Initial DOCX did not enter FontFace.load");
        viewer.clearDocument();
        const cleared = state();
        resume();
        await pending;
        await viewer.updateComplete;
        return { cleared, settled: state(), loaded, empty: viewer.getLastLoadedSource() === null };
      } finally {
        resume();
        FontFace.prototype.load = nativeLoad;
        viewer.removeEventListener("document-load", onLoad);
      }
    },
    { name: docx.name, type: docx.mimeType, encoded: docx.buffer.toString("base64") },
  );
  expect(result).toEqual({ cleared: counts(0, 0), settled: counts(0, 0), loaded: 0, empty: true });
  await expect(first.locator(".empty-state")).toBeVisible();
  await replaceDocument(first, docx);
  await expectOpen(first);
  expect(await state()).toEqual(counts(1, 0));
  await clear(first);
  expect(await state()).toEqual(counts(1, 1));
});

test("direct results release independently and reset drops all remaining uses and both caches (#1250)", async ({
  page,
}) => {
  const { load, reset, requests, state } = await setup(page);
  const urls = [`${directory}/0/fonts.json`, `${directory}/0/${file}`];
  const release = await load();
  const last = await load();
  await release();
  await release();
  expect(await state()).toEqual(counts(1, 0));
  await last();
  expect(await state()).toEqual(counts(1, 1));

  const stale = await load();
  await load();
  expect(await state()).toEqual(counts(2, 1));
  expect(requests).toEqual(urls);
  await reset("direct");
  await reset("direct");
  expect(await state()).toEqual(counts(2, 2));

  const fresh = await load();
  expect(requests).toEqual([...urls, ...urls]);
  await stale();
  expect(await state()).toEqual(counts(3, 2));
  await fresh();
  expect(await state()).toEqual(counts(3, 3));
});

for (const stage of ["fetch", "font-load"] as const) {
  test(`reset while waiting for ${stage} prevents late registration and permits a fresh load (#1250)`, async ({
    page,
  }) => {
    const { session, requests } = await setup(page);
    const result = await session.evaluate(
      async (
        { api, state },
        options: {
          stage: Stage;
          family: string;
          directory: string;
          file: string;
        },
      ) => {
        const { stage, family, directory, file } = options;
        let entered!: () => void;
        let resume!: () => void;
        const waiting = new Promise<void>((resolve) => {
          entered = resolve;
        });
        const gate = new Promise<void>((resolve) => {
          resume = resolve;
        });
        const pause = async () => {
          entered();
          await gate;
        };
        const loader = new api.WebFontLoader({
          fetchImpl: async (input, init) => {
            const response = await fetch(input, init);
            const url = input instanceof Request ? input.url : String(input);
            if (stage === "fetch" && url.endsWith(`/${file}`)) await pause();
            return response;
          },
        });
        const nativeLoad = FontFace.prototype.load;
        if (stage === "font-load") {
          FontFace.prototype.load = async function (this: FontFace) {
            const face = await nativeLoad.call(this);
            await pause();
            return face;
          };
        }
        const load = () => loader.loadFontsForDocument([family], directory);
        try {
          const pending = load();
          const paused = await Promise.race([waiting.then(() => true), pending.then(() => false)]);
          if (!paused) throw new Error(`The request completed without reaching ${stage}`);
          loader.reset();
          resume();
          const stale = await pending;
          const old = {
            assets: stale.loadedAssets.length,
            families: stale.familyMap.size,
            ...state(),
          };
          const fresh = await load();
          stale.release?.();
          const current = { assets: fresh.loadedAssets.length, ...state() };
          fresh.release?.();
          return { old, current, final: state() };
        } finally {
          resume();
          FontFace.prototype.load = nativeLoad;
          loader.reset();
        }
      },
      { stage, family, directory, file },
    );
    expect(result.old).toEqual({ assets: 0, families: 0, ...counts(0, 0) });
    expect(result.current).toEqual({ assets: 1, ...counts(1, 0) });
    expect(result.final).toEqual(counts(1, 1));
    const urls = [`${directory}/fonts.json`, `${directory}/${file}`];
    expect(requests).toEqual([...urls, ...urls]);
  });
}
