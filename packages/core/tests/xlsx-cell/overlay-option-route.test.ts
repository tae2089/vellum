import { describe, expect, it } from "vitest";
import { renderEnginePageTiles } from "../../src/engine-progressive.js";
import type { DocumentAdapter, RenderOptions, ViewerState } from "../../src/types.js";

describe("#2537 hideOverlayText reaches the adapter", () => {
  it("is passed on when set and unset otherwise", async () => {
    const seen: (boolean | undefined)[] = [];
    const adapter = {
      renderPage: async (_: number, __: HTMLCanvasElement, options: RenderOptions) => {
        seen.push(options.hideOverlayText);
      },
    } as unknown as DocumentAdapter;
    const state = { zoom: 1, rotation: 0 } as ViewerState;
    const canvas = {} as HTMLCanvasElement;
    await renderEnginePageTiles(adapter, state, 0, canvas, undefined, { hideOverlayText: true });
    await renderEnginePageTiles(adapter, state, 0, canvas);
    expect(seen).toEqual([true, undefined]);
  });
});
