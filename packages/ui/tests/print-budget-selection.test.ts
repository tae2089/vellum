import type { DocumentInfo, VellumEngine } from "@vellum-sdk/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { printDocumentHighDpi } from "../src/controllers/print-controller.js";
import * as printRenderer from "../src/controllers/print-renderer.js";
import type { PrintBudgetDecision } from "../src/controllers/print-types.js";

function makeEngine(withLayout: boolean): VellumEngine {
  const pages = [100, 200].map((size, pageIndex) => ({
    pageIndex,
    width: size,
    height: size,
    rotation: 0 as const,
  }));
  const document: DocumentInfo = {
    title: "Budget selection",
    mimeType: withLayout
      ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      : "application/pdf",
    pageCount: pages.length,
    pages,
    outline: [],
    printPages: withLayout
      ? [
          { ...pages[0], sourcePageIndex: 0 },
          { ...pages[1], sourcePageIndex: 1 },
          { ...pages[0], pageIndex: 2, sourcePageIndex: 1 },
        ]
      : undefined,
  };
  return {
    getState: () => ({ loaded: true, document, rotation: 0 }),
  } as VellumEngine;
}

function observeRenderPlan() {
  return vi.spyOn(printRenderer, "renderPrintPages").mockResolvedValue({
    images: [],
    totalPixels: 0,
    budgetCapped: false,
    status: "ready",
  });
}

const selection = [1];
const budget = { scale: 0.2, pixelBudget: { maxTotalPixels: 400 } };

afterEach(() => vi.restoreAllMocks());

describe.each([
  { name: "regular PDF", withLayout: false, allowed: [1] },
  { name: "print layout", withLayout: true, allowed: [1, 2] },
])("#4187 $name", ({ withLayout, allowed }) => {
  it("cancels when the range callback chooses only an unrequested page", async () => {
    const engine = makeEngine(withLayout);
    const render = observeRenderPlan();
    const onResult = vi.fn();
    const onBudgetExceeded = vi.fn(
      (): PrintBudgetDecision => ({ strategy: "range", pageIndices: [0] }),
    );
    await printDocumentHighDpi(engine, {
      ...budget,
      pageIndices: selection,
      onBudgetExceeded,
      onResult,
    });
    expect(render).not.toHaveBeenCalled();
    expect(onResult).toHaveBeenCalledWith(
      expect.objectContaining({ status: "cancelled", printedPages: 0 }),
    );
    expect(onBudgetExceeded).toHaveBeenCalledWith(expect.anything(), allowed);
  });

  it("keeps only originally requested print pages with a mixed range", async () => {
    const engine = makeEngine(withLayout);
    const render = observeRenderPlan();
    const last = allowed[allowed.length - 1];
    await printDocumentHighDpi(engine, {
      ...budget,
      pageIndices: selection,
      onBudgetExceeded: () => ({ strategy: "range", scale: 0.1, pageIndices: [0, last] }),
    });
    expect(render).toHaveBeenCalledWith(
      expect.objectContaining({
        plan: expect.objectContaining({ pageIndices: [last], appliedScale: 0.1 }),
      }),
    );
  });

  it("lets the callback choose any eligible page for a full-document request", async () => {
    const engine = makeEngine(withLayout);
    const render = observeRenderPlan();
    await printDocumentHighDpi(engine, {
      ...budget,
      onBudgetExceeded: () => ({ strategy: "range", pageIndices: [0] }),
    });
    expect(render).toHaveBeenCalledWith(
      expect.objectContaining({
        plan: expect.objectContaining({ pageIndices: [0], appliedScale: 0.2 }),
      }),
    );
  });
});
