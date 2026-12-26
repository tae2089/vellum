import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";

const core = `/@fs/${path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/")}`;
const files = ["rhwp.js", "rhwp_bg.wasm"] as const;
type Asset = (typeof files)[number];
const hashes: Record<string, string> = {};

test.beforeAll(async () => {
  for (const name of files) {
    const bytes = await readFile(path.resolve("packages/core/assets/wasm", name));
    hashes[name] = createHash("sha256").update(bytes).digest("hex");
  }
});

async function prepare(page: Page, assetsPath?: string) {
  await page.goto("/");
  const sample = await readFile(path.resolve("tests/fixtures/korean-sample.hwp"));
  const requested: string[] = [];
  const failed: string[] = [];
  let unavailable: Asset | undefined;
  const base = new URL(`${assetsPath ?? "/vellum-assets"}/wasm/`, page.url());
  await page.context().route(`${base.href}*`, (route) => {
    const name = new URL(route.request().url()).pathname.slice(base.pathname.length);
    requested.push(name);
    if (name === unavailable) {
      failed.push(name);
      return route.fulfill({ status: 503, body: "" });
    }
    // Mount the same local artifacts at a second path without transferring
    // the large WASM file over the Playwright control channel.
    const local = new URL(`/vellum-assets/wasm/${name}`, base);
    return route.continue({ url: local.href });
  });

  function open(assetIntegrity: Record<string, string>) {
    return page.evaluate(
      async ({ api, assetsPath, assetIntegrity, sample }) => {
        const { VellumEngine, VellumError }: typeof import("../../packages/core/src/index.js") =
          await import(api);
        const engine = new VellumEngine({
          ...(assetsPath && { assetsPath }),
          assetIntegrity,
        });
        const file = new File(
          [Uint8Array.from(atob(sample), (c) => c.charCodeAt(0))],
          "sample.hwp",
          {
            type: "application/x-hwp",
          },
        );
        try {
          const info = await engine.load(file);
          const { fullText } = await engine.getPageText(0);
          const result = await engine.search("Vellum");
          return {
            pages: info.pageCount,
            loaded: engine.getState().loaded,
            text: fullText,
            matches: result.matches.map((item) => item.pageIndex),
          };
        } catch (error) {
          if (!(error instanceof VellumError)) throw error;
          const state = engine.getState();
          return {
            code: error.code,
            errorCode: state.errorCode,
            loaded: state.loaded,
            loading: state.loading,
            hasDocument: state.document !== null,
          };
        } finally {
          engine.dispose();
        }
      },
      { api: core, assetsPath, assetIntegrity, sample: sample.toString("base64") },
    );
  }
  return {
    open,
    requested,
    failed,
    fail(name: Asset) {
      unavailable = name;
    },
  };
}

const refused = {
  code: "WASM_LOAD_FAILED",
  errorCode: "WASM_LOAD_FAILED",
  loaded: false,
  loading: false,
  hasDocument: false,
};

for (const assetsPath of [undefined, "/hwp-assets"]) {
  const mode = assetsPath ? "explicit" : "default";
  test(`verified HWP assets open and search a Korean document at the ${mode} path (#1159)`, async ({
    page,
  }) => {
    const fixture = await prepare(page, assetsPath);
    expect(await fixture.open(hashes)).toEqual({
      pages: 1,
      loaded: true,
      text: expect.stringContaining("한글"),
      matches: [0],
    });
    expect(fixture.requested.sort()).toEqual([...files].sort());
  });

  for (const name of files) {
    test(`HWP rejects mismatched and unavailable ${name} at the ${mode} path (#1159)`, async ({
      page,
    }) => {
      const fixture = await prepare(page, assetsPath);
      // Check each digest independently. A failed JS check needs no WASM download.
      expect(await fixture.open({ [name]: "0".repeat(64) })).toEqual(refused);
      expect(fixture.requested).toContain(name);
      fixture.fail(name);
      expect(await fixture.open({ [name]: hashes[name] })).toEqual(refused);
      expect(fixture.failed).toEqual([name]);
    });
  }
}
