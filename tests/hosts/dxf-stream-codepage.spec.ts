import path from "node:path";
import { expect, test } from "@playwright/test";
import type { VellumEngine } from "../../packages/core/src/engine";
import { LOCAL_CHUNK_STREAM_THRESHOLD_BYTES } from "../../packages/core/src/local-file-chunk-reader";
import { RANDOM_ACCESS_HEADER_BYTES } from "../../packages/core/src/random-access-source";
import { makeDxfCodepageFixture } from "../fixtures/dxf-codepage-fixture";

for (const [codepage, rawLabel, expected] of [
  ["ANSI_1252", [0x43, 0x61, 0x66, 0xe9], "Café"],
  ["ANSI_949", [0x81, 0x41, 0xc7, 0xd1, 0xb1, 0xdb], "갂한글"],
] as const) {
  test(`renders a streamed DXF label declared as ${codepage} #4137`, async ({ page }) => {
    await page.goto("/");
    const modulePath = path.resolve("packages/core/dist/adapters/dxf-adapter.js");
    await page.locator("vellum-viewer").evaluate(async (viewer, url) => {
      const { DxfCadDocumentAdapter } = (await import(
        url
      )) as typeof import("../../packages/core/src/adapters/dxf-adapter");
      class ObservedDxfAdapter extends DxfCadDocumentAdapter {
        private headerSize: number | undefined;

        override async load(
          ...args: Parameters<InstanceType<typeof DxfCadDocumentAdapter>["load"]>
        ) {
          const [source] = args;
          this.headerSize = source.randomAccess?.headerBytes.byteLength;
          return super.load(...args);
        }

        override async renderPage(
          ...args: Parameters<InstanceType<typeof DxfCadDocumentAdapter>["renderPage"]>
        ) {
          await super.renderPage(...args);
          const [, canvas] = args;
          const label = this.getVisibleEntities().find((entity) => entity.kind === "text");
          canvas.dataset.dxfLabel = label?.text;
          canvas.dataset.dxfHeaderSize = String(this.headerSize);
        }
      }
      const engine = (viewer as HTMLElement & { getEngine(): VellumEngine }).getEngine();
      engine.registerAdapter(new ObservedDxfAdapter());
    }, `/@fs/${modulePath}`);
    await page.locator("#file-picker").setInputFiles({
      name: "legacy-label.dxf",
      mimeType: "image/vnd.dxf",
      buffer: Buffer.from(
        makeDxfCodepageFixture({
          codepage,
          text: rawLabel,
          textOffset: LOCAL_CHUNK_STREAM_THRESHOLD_BYTES - 1,
        }),
      ),
    });

    const canvas = page.locator(".viewport canvas").first();
    await expect(canvas).toBeVisible();
    await expect(canvas).toHaveAttribute(
      "data-dxf-header-size",
      String(RANDOM_ACCESS_HEADER_BYTES),
    );
    await expect(canvas).toHaveAttribute("data-dxf-label", expected);
  });
}
