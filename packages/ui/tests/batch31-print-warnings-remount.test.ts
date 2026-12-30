import { type Annotation, getMessages } from "@vellum-sdk/core";
import { nothing } from "lit";
import { describe, expect, it, vi } from "vitest";
import { renderDocumentWarningsBanner } from "../src/components/warning-banner.js";
import { drawAnnotationsOnCanvas } from "../src/controllers/print-annotations.js";
import { scheduleViewerDisconnectDispose } from "../src/controllers/viewer-lifecycle.js";

function makeCtxSpy() {
  const calls: Array<{ fn: string; args: unknown[] }> = [];
  const rec =
    (fn: string) =>
    (...args: unknown[]) => {
      calls.push({ fn, args });
    };
  const ctx = {
    save: rec("save"),
    restore: rec("restore"),
    beginPath: rec("beginPath"),
    closePath: rec("closePath"),
    moveTo: rec("moveTo"),
    lineTo: rec("lineTo"),
    quadraticCurveTo: rec("quadraticCurveTo"),
    stroke: rec("stroke"),
    fill: rec("fill"),
    fillRect: rec("fillRect"),
    rect: rec("rect"),
    clip: rec("clip"),
    strokeRect: rec("strokeRect"),
    fillText: rec("fillText"),
    drawImage: rec("drawImage"),
    translate: rec("translate"),
    rotate: rec("rotate"),
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    font: "",
    textAlign: "start",
    textBaseline: "alphabetic",
  } as unknown as CanvasRenderingContext2D;
  return { ctx, calls };
}

function baseAnnot(kind: Annotation["kind"], id: string): Annotation {
  return {
    id,
    pageIndex: 0,
    rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.1 },
    color: { r: 220, g: 38, b: 38, a: 255 },
    author: "tester",
    createdAt: null,
    kind,
  };
}

describe("Batch 31 UI: print annotations, warning banner, DOM reparenting", () => {
  it("#647 draws arrow, polygon, polyline, cloud, note, callout, and multi-line freeText", async () => {
    const { ctx, calls } = makeCtxSpy();
    const annotations: Annotation[] = [
      baseAnnot(
        { type: "arrow", start: { x: 0.1, y: 0.1 }, end: { x: 0.3, y: 0.2 }, strokeWidth: 0.004 },
        "a1",
      ),
      baseAnnot(
        {
          type: "polygon",
          vertices: [
            { x: 0.1, y: 0.2 },
            { x: 0.2, y: 0.3 },
            { x: 0.1, y: 0.4 },
          ],
          strokeWidth: 0.004,
          closed: true,
        },
        "p1",
      ),
      baseAnnot(
        {
          type: "polygon",
          vertices: [
            { x: 0.2, y: 0.2 },
            { x: 0.3, y: 0.3 },
          ],
          strokeWidth: 0.004,
          closed: false,
        },
        "p2",
      ),
      baseAnnot({ type: "cloud", strokeWidth: 0.004 }, "c1"),
      baseAnnot({ type: "note", contents: "Check this" }, "n1"),
      baseAnnot(
        {
          type: "callout",
          text: "Line 1\nLine 2",
          anchor: { x: 0.05, y: 0.05 },
          knee: { x: 0.08, y: 0.1 },
        },
        "ca1",
      ),
      baseAnnot({ type: "freeText", text: "First\nSecond", fontSize: 12 }, "f1"),
    ];

    const result = await drawAnnotationsOnCanvas(ctx, annotations, 800, 1000, 0);
    expect(result.drawnCount).toBe(annotations.length);
    expect(result.skippedTypes).toEqual([]);
    expect(calls.filter((c) => c.fn === "quadraticCurveTo").length).toBeGreaterThan(0);
    const drawnTexts = calls.filter((c) => c.fn === "fillText").map((c) => c.args[0]);
    expect(drawnTexts).toEqual(expect.arrayContaining(["Line 1", "Line 2", "First", "Second"]));
  });

  it("#647 draws stamp image via drawImage when imageDataUrl is provided and warns on unknown kinds", async () => {
    const origImage = globalThis.Image;
    class FakeImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_v: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal("Image", FakeImage);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { ctx, calls } = makeCtxSpy();
      const stamp = baseAnnot(
        { type: "stamp", label: "APPROVED", imageDataUrl: "data:image/png;base64,iVBORw0KGgo=" },
        "s1",
      );
      const unknown = {
        ...baseAnnot({ type: "note", contents: "" }, "u1"),
        kind: { type: "futureKind" } as unknown as Annotation["kind"],
      };
      const res = await drawAnnotationsOnCanvas(ctx, [stamp, unknown], 800, 1000, 0);
      expect(res.drawnCount).toBe(1);
      expect(res.skippedTypes).toEqual(["futureKind"]);
      expect(calls.some((c) => c.fn === "drawImage")).toBe(true);
      expect(warnSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.stubGlobal("Image", origImage);
      warnSpy.mockRestore();
    }
  });

  it("#677 renders expandable and dismissible document warnings banner in ko/en", () => {
    const flatten = (tpl: unknown): string => {
      if (tpl === nothing || tpl === null || tpl === undefined) return "";
      if (Array.isArray(tpl)) return tpl.map(flatten).join("");
      if (typeof tpl === "object" && "strings" in tpl && "values" in tpl) {
        const t = tpl as { strings: readonly string[]; values: readonly unknown[] };
        return t.strings.map((s, i) => s + flatten(t.values[i])).join("");
      }
      return String(tpl);
    };
    const warnings = ["Unsupported DXF entity omitted: SPLINE (2)."];
    const koCollapsed = flatten(
      renderDocumentWarningsBanner({
        warnings,
        expanded: false,
        dismissed: false,
        messages: getMessages("ko").ui,
        onToggleExpand: () => {},
        onDismiss: () => {},
      }),
    );
    expect(koCollapsed).toContain("document-warnings-banner");
    expect(koCollapsed).toContain("문서 변환 경고");
    expect(koCollapsed).not.toContain("document-warnings-list");

    const enExpanded = flatten(
      renderDocumentWarningsBanner({
        warnings,
        expanded: true,
        dismissed: false,
        messages: getMessages("en").ui,
        onToggleExpand: () => {},
        onDismiss: () => {},
      }),
    );
    expect(enExpanded).toContain("Document warnings");
    expect(enExpanded).toContain("document-warnings-list");
    expect(enExpanded).toContain("SPLINE (2)");

    const dismissed = renderDocumentWarningsBanner({
      warnings,
      expanded: true,
      dismissed: true,
      messages: getMessages("en").ui,
      onToggleExpand: () => {},
      onDismiss: () => {},
    });
    expect(dismissed).toBe(nothing);
  });

  it("#691 defers disconnect disposal so same-task reparenting preserves engine while true disconnect closes", async () => {
    let connected = true;
    const onDispose = vi.fn();
    const onDocumentClosed = vi.fn();
    const pending: boolean[] = [];
    const closed: boolean[] = [];

    // Same-task reparenting: disconnected then synchronously reconnected before microtask runs
    scheduleViewerDisconnectDispose({
      isConnected: () => connected,
      hasDocument: () => true,
      onDispose,
      onDocumentClosed,
      markPending: (v) => pending.push(v),
      markDisposedWithDoc: (v) => closed.push(v),
    });
    await Promise.resolve();
    expect(onDispose).not.toHaveBeenCalled();
    expect(onDocumentClosed).not.toHaveBeenCalled();

    // True disconnect: remains disconnected past microtask
    connected = false;
    scheduleViewerDisconnectDispose({
      isConnected: () => connected,
      hasDocument: () => true,
      onDispose,
      onDocumentClosed,
      markPending: (v) => pending.push(v),
      markDisposedWithDoc: (v) => closed.push(v),
    });
    await Promise.resolve();
    expect(onDispose).toHaveBeenCalledTimes(1);
    expect(onDocumentClosed).toHaveBeenCalledTimes(1);
    expect(closed).toEqual([true]);
  });
});
