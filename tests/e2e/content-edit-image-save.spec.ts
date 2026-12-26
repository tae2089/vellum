import path from "node:path";
import { expect, test } from "@playwright/test";
import type {
  ContentEditCommand,
  NormalizedRect,
  PdfImageObjectInfo,
} from "../../packages/core/src/index.js";
import type { VellumContentEditOverlayElement } from "../../packages/ui/src/components/content-edit-overlay.js";
import { loadDemoComponents } from "./load-demo-components";

interface Saved {
  image: PdfImageObjectInfo;
  pixels: ArrayBuffer;
  applied: boolean;
  beforeSave: NormalizedRect;
  error?: string;
}

test("an image survives invalid edits and a valid resize round-trips in the saved PDF (#1631)", async ({
  page,
}) => {
  await page.goto("/");
  await loadDemoComponents(page, "vellum-content-edit-overlay");
  const url = `/@fs/${path.resolve("tests/e2e/image-edit-worker.ts").replaceAll(path.sep, "/")}`;
  const session = await page.evaluateHandle(async (url) => {
    const worker = new Worker(url, { type: "module" });
    const request = (data: { rect?: NormalizedRect; wasm?: string }) =>
      new Promise<Saved>((resolve, reject) => {
        worker.onmessage = ({ data }: MessageEvent<Saved>) =>
          data.error ? reject(new Error(data.error)) : resolve(data);
        worker.onerror = (event) => reject(new Error(event.message));
        worker.postMessage(data);
      });
    const initial = await request({ wasm: new URL("/vellum-assets/wasm", location.href).href });
    const source = new Uint8Array(initial.pixels);
    const overlay = document.createElement(
      "vellum-content-edit-overlay",
    ) as VellumContentEditOverlayElement;
    overlay.imageObjects = [initial.image];
    document.body.replaceChildren(overlay);
    const commands: ContentEditCommand[] = [];
    let save: Promise<Saved> | undefined;
    overlay.addEventListener("vellum-content-edit-image", (event) => {
      const cmd = (event as CustomEvent<ContentEditCommand>).detail;
      commands.push(cmd);
      if (cmd.kind === "transform-image") save = request({ rect: cmd.after });
    });
    await overlay.updateComplete;
    async function check(direct?: NormalizedRect) {
      const { image, pixels, applied, beforeSave } = await (save ?? request({ rect: direct }));
      const data = new Uint8Array(pixels);
      const unchanged = source.length === data.length && source.every((b, i) => b === data[i]);
      let colored = 0;
      // All four fixture colors, including the yellow sun, have green below 230.
      for (let i = 0; i < data.length; i += 4) if (data[i + 1] < 230) colored++;
      return { image: image.rect, applied, beforeSave, unchanged, commands, colored };
    }
    return { worker, check };
  }, url);
  const host = page.locator("vellum-content-edit-overlay");
  const fields = host.locator('[data-editor="image"] input');
  const apply = host.locator('[data-action="apply-image"]');
  const original = { left: 0, top: 0, width: 1, height: 1 };
  const intact = {
    image: original,
    applied: false,
    beforeSave: original,
    unchanged: true,
    commands: [],
    colored: 600 * 400,
  };
  await host.locator("[data-image-obj]").click();
  for (const [field, value] of [
    [2, ""],
    [3, ""],
    [2, "-0.5"],
    [3, "0"],
  ] as const) {
    await fields.nth(field).fill(value);
    await fields.nth(field).press("Tab");
    await expect(apply).toBeDisabled();
    await expect(host.getByRole("alert")).toBeVisible();
    expect(await session.evaluate(({ check }) => check())).toEqual(intact);
    // Verify the independent Worker guard even when a host bypasses the UI.
    const direct = {
      ...original,
      [field === 2 ? "width" : "height"]: value === "" ? Number.NaN : Number(value),
    };
    expect(await session.evaluate(({ check }, rect) => check(rect), direct)).toEqual(intact);
    await fields.nth(field).fill("1");
  }
  const rect = { left: 0.2, top: 0.1, width: 0.6, height: 0.8 };
  for (const [i, n] of Object.values(rect).entries()) await fields.nth(i).fill(String(n));
  await apply.click();
  const saved = await session.evaluate(({ check }) => check());
  expect(saved.commands).toEqual([
    { kind: "transform-image", pageIndex: 0, objectIndex: 0, before: original, after: rect },
  ]);
  expect(saved.applied).toBe(true);
  expect(saved.unchanged).toBe(false);
  for (const key of ["left", "top", "width", "height"] as const) {
    expect(saved.beforeSave[key]).toBeCloseTo(rect[key], 4);
    expect(saved.image[key]).toBeCloseTo(rect[key], 4);
  }
  // Permit up to a one-pixel interpolation border.
  expect(saved.colored).toBeGreaterThanOrEqual(358 * 318);
  expect(saved.colored).toBeLessThanOrEqual(362 * 322);
  await session.evaluate(({ worker }) => worker.terminate());
});
