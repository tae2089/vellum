import path from "node:path";
import { expect, type Locator, test } from "@playwright/test";
import { replaceDocument } from "./replace-document";

// Each INSERT references a missing block so the DXF adapter supplies real, distinct warnings.
function drawing(name: string, ...blocks: string[]) {
  const records = [
    "0\nSECTION\n2\nENTITIES",
    "0\nLINE\n10\n0\n20\n0\n11\n100\n21\n50",
    ...blocks.map((block) => `0\nINSERT\n2\n${block}\n10\n0\n20\n0`),
    "0\nENDSEC\n0\nEOF\n",
  ];
  return {
    name: `${name}.dxf`,
    mimeType: "image/vnd.dxf",
    buffer: Buffer.from(records.join("\n")),
  };
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();
  const modulePath = path.resolve("packages/core/dist/adapters/dxf-adapter.js");
  await viewer.evaluate(async (el, url) => {
    const { DxfCadDocumentAdapter } = await import(url);
    type Viewer = HTMLElement & { getEngine(): { registerAdapter(adapter: unknown): void } };
    (el as Viewer).getEngine().registerAdapter(new DxfCadDocumentAdapter());
  }, `/@fs/${modulePath}`);
});

async function expectCollapsed(banner: Locator, count: number) {
  await expect(banner).toBeVisible();
  await expect(banner).toHaveRole("status");
  await expect(banner).toHaveAttribute("aria-live", "polite");
  await expect(banner).toContainText(`Document warnings (${count})`);
  const toggle = banner.getByRole("button", { name: "Show details" });
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(banner.getByTestId("document-warnings-list")).toBeHidden();
  await expect(banner.getByRole("list")).toHaveCount(0);
}

async function expand(banner: Locator, ...blocks: string[]) {
  await banner.getByRole("button", { name: "Show details" }).press("Enter");
  const toggle = banner.getByRole("button", { name: "Hide details" });
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(banner.getByRole("list")).toBeVisible();
  await expect(banner.getByRole("listitem")).toHaveText(
    blocks.map((block) => `Missing DXF block definition: "${block}".`),
  );
}

test("dismissing document A by keyboard leaves document B's warnings available (#1102)", async ({
  page,
}) => {
  const viewer = page.locator("vellum-viewer");
  const banner = viewer.getByTestId("document-warnings-banner");
  await replaceDocument(viewer, drawing("A", "FRAME_A"));
  await expectCollapsed(banner, 1);
  await banner.getByRole("button", { name: "Close" }).press("Space");
  await expect(banner).toHaveCount(0);

  await replaceDocument(viewer, drawing("B", "FRAME_B", "LAMP_B"));
  await expectCollapsed(banner, 2);
  await expand(banner, "FRAME_B", "LAMP_B");
  await banner.getByRole("button", { name: "Hide details" }).press("Space");
  await expectCollapsed(banner, 2);
});

test("expanded details reset for an equal warning count and disappear on a clean document (#1102)", async ({
  page,
}) => {
  const viewer = page.locator("vellum-viewer");
  const banner = viewer.getByTestId("document-warnings-banner");
  await replaceDocument(viewer, drawing("A", "FRAME_A"));
  await expectCollapsed(banner, 1);
  await expand(banner, "FRAME_A");

  await replaceDocument(viewer, drawing("B", "FRAME_B"));
  await expectCollapsed(banner, 1);
  await expand(banner, "FRAME_B");
  await expect(banner).not.toContainText("FRAME_A");

  await replaceDocument(viewer, drawing("C"));
  await expect(banner).toHaveCount(0);
  await expect(viewer.getByTestId("document-warnings-list")).toHaveCount(0);
});
