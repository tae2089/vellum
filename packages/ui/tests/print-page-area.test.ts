import type { Annotation, VellumEngine } from "@vellum-sdk/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderPrintPages } from "../src/controllers/print-renderer.js";

type RenderPage = VellumEngine["renderPage"];

const highlight: Annotation = {
  id: "h",
  pageIndex: 0,
  rect: { x: 0.5, y: 0.5, width: 0.1, height: 0.1 },
  author: null,
  createdAt: null,
  color: { r: 255, g: 230, b: 0, a: 255 },
  kind: { type: "highlight", quads: [{ x: 0.5, y: 0.5, width: 0.1, height: 0.1 }] },
};

/** Prints one annotated page and returns where the highlight lands on the canvas. */
async function printedHighlight(renderPage: RenderPage) {
  let [tx, ty] = [0, 0];
  const boxes: number[][] = [];
  const saved: Array<[number, number]> = [];
  const ctx = new Proxy({} as Record<string | symbol, unknown>, {
    get: (own, key) => {
      if (key === "save") return () => saved.push([tx, ty]);
      if (key === "restore") return () => ([tx, ty] = saved.pop() ?? [0, 0]);
      if (key === "translate") return (x: number, y: number) => ([tx, ty] = [tx + x, ty + y]);
      if (key === "fillRect" || key === "rect") {
        return (x: number, y: number, w: number, h: number) => boxes.push([x + tx, y + ty, w, h]);
      }
      return own[key] ?? (() => {});
    },
  });
  const canvas = { width: 0, height: 0, getContext: () => ctx, toDataURL: () => "data:," };
  vi.stubGlobal("document", { createElement: () => canvas });
  const engine = {
    renderPage,
    listAnnotations: async () => [highlight],
    getState: () => ({ document: { pages: [{ pageIndex: 0, width: 400, height: 400 }] } }),
  } as unknown as VellumEngine;
  const result = await renderPrintPages({
    engine,
    plan: { pageIndices: [0], appliedScale: 1, partialReason: null as never },
    rotation: 0,
    includeAnnotations: true,
    maxTotalPixels: 1e9,
    isActive: () => true,
  });
  expect(result.status).toBe("ready");
  return boxes[0]?.map(Math.round);
}

describe("annotations on a page that is laid out differently for print (#2472)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("follows the cells when the page reports where they went", async () => {
    const box = await printedHighlight(async (_page, canvas, options) => {
      canvas.width = 300;
      canvas.height = 300;
      options?.print?.onPageArea?.({ x: -40, y: -60, width: 400, height: 400 });
    });
    expect(box).toEqual([160, 140, 40, 40]);
  });

  it("uses the whole canvas when the page is printed as shown", async () => {
    const box = await printedHighlight(async (_page, canvas) => {
      canvas.width = 400;
      canvas.height = 400;
    });
    expect(box).toEqual([200, 200, 40, 40]);
  });
});
