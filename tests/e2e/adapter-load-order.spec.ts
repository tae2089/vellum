import { expect, type Locator, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";

async function expectCurrentImage(viewer: Locator, zoom: number) {
  await expect(viewer.locator(".page-input")).toHaveValue("1");
  await expect(viewer.locator(".page-input + span")).toHaveText("/ 1");
  await expect(viewer.locator(".error-banner")).toHaveCount(0);
  const canvas = viewer.locator('.page-slot[data-page="0"] canvas');
  await expect(canvas).toBeInViewport();
  await expect
    .poll(() =>
      canvas.evaluate((el) => {
        const target = el as HTMLCanvasElement;
        const ctx = target.getContext("2d");
        if (!ctx || !target.width || !target.height) return null;
        const [r, g, b, a] = ctx.getImageData(target.width / 2, target.height / 2, 1, 1).data;
        return {
          width: target.style.width,
          height: target.style.height,
          // Allow small color conversion differences across browser canvas backends.
          green: g > 140 && r < 65 && b < 135 && a === 255,
        };
      }),
    )
    .toEqual({ width: `${320 * zoom}px`, height: `${180 * zoom}px`, green: true });
}

test("a delayed first PNG cannot replace the newer image after a fresh render (#1287)", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.name));
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();
  const probe = await viewer.evaluateHandle(async (el) => {
    const host = el as VellumViewerElement;
    async function png(name: string, width: number, height: number, color: string) {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Missing PNG fixture context");
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = "white";
      ctx.font = "bold 18px sans-serif";
      ctx.fillText(name, 16, 32);
      const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png"));
      if (!blob) throw new Error("Failed to encode PNG fixture");
      return new File([blob], name, { type: "image/png" });
    }
    const first = await png("first.png", 160, 112, "#dd3333");
    const second = await png("current.png", 320, 180, "#18a45a");
    const loads: string[] = [];
    const errors: string[] = [];
    host.addEventListener("document-load", (e) => loads.push((e as CustomEvent).detail.title));
    host.addEventListener("viewer-error", (e) => errors.push((e as CustomEvent).detail.code));
    const closed = { first: 0, current: 0 };
    const decoded: number[] = [];
    let signalDecoded!: () => void;
    let release!: () => void;
    const ready = new Promise<void>((resolve) => {
      signalDecoded = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const nativeDecode = window.createImageBitmap;
    window.createImageBitmap = new Proxy(nativeDecode, {
      async apply(target, receiver, args) {
        const bitmap: ImageBitmap = await Reflect.apply(target, receiver, args);
        if (!(args[0] instanceof Blob) || args[0].type !== "image/png") return bitmap;
        const key = bitmap.width === 160 ? "first" : "current";
        const close = bitmap.close.bind(bitmap);
        bitmap.close = () => {
          closed[key]++;
          close();
        };
        decoded.push(bitmap.width);
        if (key === "first") {
          signalDecoded();
          await gate;
        }
        return bitmap;
      },
    });
    try {
      const pending = host.loadDocument(first);
      await Promise.race([ready, pending]);
      if (decoded[0] !== 160) throw new Error("The first PNG never reached the decoder gate");
      await host.loadDocument(second);
      return {
        report: () => {
          const { document, currentPage, loaded, loading, errorCode } = host.getEngine().getState();
          return {
            title: document?.title,
            currentPage,
            loaded,
            loading,
            errorCode,
            decoded,
            closed,
            loads,
            errors,
          };
        },
        finish: async () => {
          release();
          await pending;
        },
      };
    } catch (error) {
      release();
      throw error;
    } finally {
      window.createImageBitmap = nativeDecode;
    }
  });
  try {
    const expected = {
      title: "current.png",
      currentPage: 1,
      loaded: true,
      loading: false,
      errorCode: null,
      decoded: [160, 320],
      closed: { first: 0, current: 0 },
      loads: ["current.png"],
      errors: [],
    };
    await expectCurrentImage(viewer, 1);
    expect(await probe.evaluate(({ report }) => report())).toEqual(expected);
    await probe.evaluate(({ finish }) => finish());
    // Force a new draw so a stale adapter cannot hide behind previously painted pixels.
    await viewer.evaluate((el) => (el as VellumViewerElement).getEngine().setZoom(2));
    await expectCurrentImage(viewer, 2);
    expect(await probe.evaluate(({ report }) => report())).toEqual({
      ...expected,
      closed: { first: 1, current: 0 },
    });
    expect(pageErrors).toEqual([]);
  } finally {
    await probe.evaluate(({ finish }) => finish());
    await probe.dispose();
  }
});
