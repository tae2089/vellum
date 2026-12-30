import { EmailDocumentAdapter } from "@vellum-sdk/core";
import { describe, expect, it, vi } from "vitest";
import { readOptionList } from "../src/components/viewer-options.js";
import type { PageCacheController } from "../src/controllers/page-cache-controller.js";
import { createViewerEngine } from "../src/controllers/viewer-engine.js";
import { ViewportRenderController } from "../src/controllers/viewport-render-controller.js";
import { VellumViewerElement } from "../src/vellum-viewer.js";

const email = new File(
  ["From: sender@example.test\r\nTo: reviewer@example.test\r\nSubject: Report\r\n\r\nReport ready"],
  "example.eml",
  { type: "message/rfc822" },
);

describe("Viewer policies (#1637)", () => {
  it("takes font digests only from the viewer property at the start of each load (#1146)", async () => {
    const viewer = new VellumViewerElement();
    expect(VellumViewerElement.observedAttributes).not.toContain("font-integrity");
    expect(VellumViewerElement.observedAttributes).not.toContain("fontintegrity");
    viewer.customFontUrl = "/fonts";
    const engine = createViewerEngine(viewer);
    const adapter = new EmailDocumentAdapter();
    const capture = vi.spyOn(adapter, "load");
    engine.registerAdapter(adapter);
    try {
      const digest = "a".repeat(64);
      const map = { "sample.ttf": digest };
      viewer.fontIntegrity = map;
      const first = engine.load(email);
      map["sample.ttf"] = "b".repeat(64);
      viewer.fontIntegrity = {};
      await first;
      await engine.load(email);
      viewer.fontIntegrity = undefined;
      await engine.load(email);
      expect(capture.mock.calls.map(([, options]) => options.fontIntegrity)).toEqual([
        { "sample.ttf": digest },
        {},
        undefined,
      ]);
      expect(capture.mock.calls[0][1].customFontUrl).toBe("/fonts");
    } finally {
      engine.dispose();
    }
  });

  it("honors author restriction even before the next render", async () => {
    const viewer = new VellumViewerElement();
    viewer.initEngine();
    const engine = viewer.getEngine();
    try {
      const importXml = vi.spyOn(engine, "importXfdf").mockResolvedValue(1);
      viewer.restrictToOwnAuthor = true;
      expect(await viewer.importXfdf("<xfdf/>")).toBe(0);
      expect(importXml).not.toHaveBeenCalled();
    } finally {
      engine.dispose();
    }
  });

  it("distinguishes missing and empty lists and trims entries", () => {
    expect(readOptionList(null)).toBeUndefined();
    expect(readOptionList("")).toEqual([]);
    expect(readOptionList(" , , ")).toEqual([]);
    expect(readOptionList(" pdf-wasm , email , ")).toEqual(["pdf-wasm", "email"]);
  });

  it("keeps selection and address display independent between viewer engines", async () => {
    const a = new VellumViewerElement();
    const b = new VellumViewerElement();
    a.hideAddressHeaders = true;
    a.allowedAdapters = ["email"];
    a.initEngine();
    b.initEngine();
    const first = a.getEngine();
    const second = b.getEngine();
    try {
      await Promise.all([first.load(email), second.load(email)]);
      expect((await first.search("sender")).matches).toHaveLength(0);
      expect((await second.search("sender")).matches).toHaveLength(1);
      a.hideAddressHeaders = false;
      a.allowedAdapters = [];
      await expect(first.load(email)).rejects.toMatchObject({ code: "UNSUPPORTED_FORMAT" });
      expect((await first.getPageText(0)).fullText).toContain("Report ready");
      expect((await first.search("sender")).matches).toHaveLength(0);
      a.allowedAdapters = undefined;
      await first.load(email);
      expect((await first.search("sender")).matches).toHaveLength(1);
    } finally {
      first.dispose();
      second.dispose();
    }
  });

  it("keeps a registered email adapter's private defaults when the host omits the option", async () => {
    const engine = createViewerEngine(new VellumViewerElement());
    engine.registerAdapter(new EmailDocumentAdapter({ hideAddressHeaders: true }));
    try {
      await engine.load(email);
      expect((await engine.getPageText(0)).fullText).not.toContain("sender@example.test");
    } finally {
      engine.dispose();
    }
  });

  it("applies a new memory budget immediately while protecting visible pages", () => {
    const renderer = new ViewportRenderController();
    const { pageCache, visiblePages } = renderer as unknown as {
      pageCache: PageCacheController;
      visiblePages: Set<number>;
    };
    const first = { width: 100, height: 100 };
    const second = { width: 100, height: 100 };
    pageCache.markRendered(0, first);
    pageCache.markRendered(1, second);
    visiblePages.add(0);
    renderer.setLimit(14, 20000);
    expect(pageCache.getEstimatedMemoryBytes()).toBe(40000);
    expect(pageCache.has(0)).toBe(true);
    expect(second).toEqual({ width: 0, height: 0 });
    visiblePages.clear();
    pageCache.prune(visiblePages);
    expect(pageCache.getEstimatedMemoryBytes()).toBe(0);
    renderer.setLimit(14, undefined);
    expect(pageCache.limit).toBe(14);
    expect(pageCache.memoryBudgetBytes).toBeUndefined();
  });
});
