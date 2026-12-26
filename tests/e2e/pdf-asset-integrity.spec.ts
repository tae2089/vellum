import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { buildVersionPdf } from "./range-version-fixture";

const core = `/@fs/${path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/")}`;
const files = ["pdfium.mjs", "pdfium.wasm", "vellum_core.mjs", "vellum_core.wasm"] as const;
type Asset = (typeof files)[number];
const koreanTitle = "Vellum 한글 PDF 렌더링 테스트";

async function assetHashes() {
  const entries = await Promise.all(
    files.map(async (name) => {
      const bytes = await readFile(path.resolve("packages/core/assets/wasm", name));
      return [name, createHash("sha256").update(bytes).digest("hex")] as const;
    }),
  );
  return Object.fromEntries(entries);
}

async function servePdf(page: Page, pdf: Buffer) {
  const url = new URL("/integrity.pdf", page.url()).href;
  let ranges = 0;
  const headers = {
    "content-type": "application/pdf",
    "accept-ranges": "bytes",
    etag: '"integrity-sample"',
  };
  await page.route(url, (route) => {
    const request = route.request();
    if (request.method() === "HEAD") {
      return route.fulfill({ headers: { ...headers, "content-length": String(pdf.length) } });
    }
    const range = request.headers().range?.match(/^bytes=(\d+)-(\d+)$/);
    if (!range) return route.fulfill({ headers, body: pdf });
    const start = Number(range[1]);
    const end = Math.min(Number(range[2]), pdf.length - 1);
    ranges++;
    return route.fulfill({
      status: 206,
      headers: { ...headers, "content-range": `bytes ${start}-${end}/${pdf.length}` },
      body: pdf.subarray(start, end + 1),
    });
  });
  return { url, ranges: () => ranges };
}

async function setup(page: Page, progressive: boolean) {
  await page.goto("/");
  const pdf = await readFile(path.resolve("tests/fixtures/korean-sample.pdf"));
  const source = await servePdf(page, pdf);
  const requests: string[] = [];
  const failures: string[] = [];
  let unavailable: Asset | undefined;
  const assets = new URL("/vellum-assets/wasm/", page.url()).href;
  await page.context().route(`${assets}*`, (route) => {
    const name = new URL(route.request().url()).pathname.slice("/vellum-assets/wasm/".length);
    requests.push(name);
    if (name === unavailable) {
      failures.push(name);
      return route.fulfill({ status: 503, body: "" });
    }
    return route.continue();
  });

  const session = await page.evaluateHandle(
    async ({ api, hashes, url, original, sample }) => {
      const { VellumEngine, VellumError }: typeof import("../../packages/core/src/index.js") =
        await import(api);
      let expected = hashes;
      const engine = new VellumEngine({
        assetsPath: "/vellum-assets",
        get assetIntegrity() {
          return expected;
        },
      });
      const file = (data: string, name: string) =>
        new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], name, {
          type: "application/pdf",
        });
      const load = () =>
        url
          ? engine.load(url, { enableProgressiveStreaming: true, rangeChunkSize: 4096 })
          : engine.load(file(sample, "integrity.pdf"));
      async function addMark() {
        const color = { r: 0, g: 200, b: 70, a: 255 };
        await engine.addAnnotation({
          id: "integrity-mark",
          pageIndex: 0,
          rect: { x: 0.65, y: 0.7, width: 0.2, height: 0.1 },
          color,
          author: null,
          createdAt: null,
          kind: { type: "rectangle", strokeWidth: 0.004, fill: color },
        });
      }
      async function contents() {
        const { document } = engine.getState();
        return {
          title: document?.title,
          pageCount: document?.pageCount,
          text: (await engine.getPageText(0)).fullText,
          marks: (await engine.listAnnotations()).map((mark) => mark.id),
        };
      }
      return {
        async startOriginal() {
          await engine.load(file(original, "original.pdf"));
          await addMark();
          return contents();
        },
        async open() {
          await load();
          return contents();
        },
        async attempt(mismatch?: Asset) {
          const before = engine.getState().document;
          // Change only the caller's expectation. All served files are the real local assets.
          if (mismatch) expected = { ...hashes, [mismatch]: "0".repeat(64) };
          try {
            await load();
            return null;
          } catch (error) {
            if (!(error instanceof VellumError)) throw error;
            const state = engine.getState();
            return {
              code: error.code,
              errorCode: state.errorCode,
              loaded: state.loaded,
              loading: state.loading,
              unchanged: state.document === before,
              current: state.document ? await contents() : null,
            };
          } finally {
            expected = hashes;
          }
        },
        async saveAndReopen() {
          await addMark();
          const before = await contents();
          const bytes = await engine.saveDocument({ includeAnnotations: true, flatten: true });
          const saved = new File([new Uint8Array(bytes)], "saved.pdf", { type: "application/pdf" });
          await engine.load(saved);
          const canvas = document.createElement("canvas");
          await engine.renderPage(0, canvas, { devicePixelRatio: 1, scale: 1 });
          const ctx = canvas.getContext("2d");
          if (!ctx) throw new Error("Missing canvas context");
          const [r, g, b] = ctx.getImageData(canvas.width * 0.75, canvas.height * 0.75, 1, 1).data;
          return {
            before,
            after: await contents(),
            validHeader: new TextDecoder().decode(bytes.subarray(0, 5)) === "%PDF-",
            painted: r < 40 && g > 160 && b < 110,
          };
        },
        dispose: () => engine.dispose(),
      };
    },
    {
      api: core,
      hashes: await assetHashes(),
      url: progressive ? source.url : undefined,
      original: buildVersionPdf("A").toString("base64"),
      sample: pdf.toString("base64"),
    },
  );
  return {
    session,
    requests,
    failures,
    ranges: source.ranges,
    failAsset(name?: Asset) {
      unavailable = name;
    },
    async dispose() {
      await session.evaluate(({ dispose }) => dispose());
      await session.dispose();
    },
  };
}

const loaded = {
  title: "integrity.pdf",
  text: expect.stringContaining(koreanTitle),
  pageCount: 2,
  marks: [],
};
const refused = {
  code: "WASM_LOAD_FAILED",
  errorCode: "WASM_LOAD_FAILED",
  loaded: false,
  loading: false,
  unchanged: true,
  current: null,
};

for (const mode of ["file", "progressive"] as const) {
  const progressive = mode === "progressive";

  test(`verified ${mode} PDF opens, annotates, saves and reopens with all four assets (#1159)`, async ({
    page,
  }) => {
    const fixture = await setup(page, progressive);
    const { session, requests, ranges } = fixture;
    try {
      expect(await session.evaluate(({ open }) => open())).toEqual(loaded);
      expect(ranges() > 0).toBe(progressive);
      expect(requests.splice(0).sort()).toEqual([...files].sort());
      const copy = await session.evaluate(({ saveAndReopen }) => saveAndReopen());
      expect(copy).toEqual({
        before: { ...loaded, marks: ["integrity-mark"] },
        after: { ...loaded, title: "saved.pdf" },
        validHeader: true,
        painted: true,
      });
      expect(requests.sort()).toEqual([...files].sort());
    } finally {
      await fixture.dispose();
    }
  });

  for (const asset of files) {
    test(`${mode} PDF rejects a mismatched or unavailable ${asset} before opening (#1159)`, async ({
      page,
    }) => {
      const fixture = await setup(page, progressive);
      const { session, requests, failures } = fixture;
      try {
        expect(await session.evaluate(({ attempt }, name) => attempt(name), asset)).toEqual(
          refused,
        );
        expect(requests).toContain(asset);
        fixture.failAsset(asset);
        expect(await session.evaluate(({ attempt }) => attempt())).toEqual(refused);
        expect(failures).toEqual([asset]);
        expect(fixture.ranges()).toBe(0);
      } finally {
        await fixture.dispose();
      }
    });
  }

  test(`${mode} PDF keeps the previous edits after integrity failures and permits a retry (#1159)`, async ({
    page,
  }) => {
    const fixture = await setup(page, progressive);
    const { session } = fixture;
    try {
      const previous = await session.evaluate(({ startOriginal }) => startOriginal());
      expect(previous).toMatchObject({
        title: "original.pdf",
        text: expect.stringContaining("Edition A"),
        marks: ["integrity-mark"],
      });
      const retained = { ...refused, loaded: true, errorCode: null, current: previous };
      expect(await session.evaluate(({ attempt }) => attempt("pdfium.wasm"))).toEqual(retained);
      fixture.failAsset("vellum_core.mjs");
      expect(await session.evaluate(({ attempt }) => attempt())).toEqual(retained);
      expect(fixture.failures).toEqual(["vellum_core.mjs"]);
      fixture.failAsset();
      expect(await session.evaluate(({ open }) => open())).toEqual(loaded);
      expect(fixture.ranges() > 0).toBe(progressive);
    } finally {
      await fixture.dispose();
    }
  });
}
