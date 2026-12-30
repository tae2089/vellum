import type { Annotation, PageInfo } from "@vellum-sdk/core";
import { describe, expect, it, vi } from "vitest";
import { markupLine } from "../src/controllers/annotation-geometry.js";
import { drawAnnotationsOnCanvas } from "../src/controllers/print-annotations.js";
import { printAnnotationScale } from "../src/controllers/print-controller.js";

const page: PageInfo = { pageIndex: 0, width: 300, height: 400, rotation: 0 };
function mark(kind: Annotation["kind"]): Annotation {
  return {
    id: "test",
    pageIndex: 0,
    rect: { x: 0.1, y: 0.2, width: 0.5, height: 0.1 },
    author: null,
    createdAt: null,
    color: { r: 2, g: 98, b: 50, a: 255 },
    kind,
  };
}

function textCanvas() {
  const spy = {
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
    beginPath: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    fillText: vi.fn<(text: string, x: number, y: number) => void>(),
  };
  return { ctx: spy as unknown as CanvasRenderingContext2D, spy };
}

describe("print annotation scale and rotation", () => {
  it("uses the rendered pixels per point including page rotation and canvas limits", () => {
    expect(printAnnotationScale(page, 800, 0, 2)).toBe(2);
    expect(printAnnotationScale(page, 600, 90, 2)).toBe(2);
    expect(printAnnotationScale(page, 400, 180, 1)).toBe(1);
    expect(printAnnotationScale({ ...page, rotation: 90 }, 450, 270, 3)).toBe(1.5);
    expect(printAnnotationScale({ ...page, height: 8000 }, 4000, 0, 2)).toBe(0.5);
    expect(printAnnotationScale(undefined, 600, 0, 3)).toBe(3);
  });

  it.each([
    [0, false, 1],
    [90, true, 0],
    [180, false, 0],
    [270, true, 1],
  ] as const)("places lines within the quad at %i degrees", (rotation, vertical, offset) => {
    expect(markupLine("underline", rotation, 1.5)).toEqual({ vertical, offset, thickness: 3 });
    expect(markupLine("strikeOut", rotation, 2)).toEqual({ vertical, offset: 0.5, thickness: 4 });
  });

  it("bounds line width to thin quads and paints each one", async () => {
    const fillRect = vi.fn();
    const ctx = {
      fillRect,
      save: vi.fn(),
      restore: vi.fn(),
    } as unknown as CanvasRenderingContext2D;
    const line = mark({
      type: "underline",
      quads: [
        { x: 0, y: 0.25, width: 0.375, height: 1 / 512 },
        { x: 0.5, y: 0.5, width: 0.25, height: 0.125 },
      ],
    });
    await drawAnnotationsOnCanvas(ctx, [line], 512, 384, 90, 2);
    expect(fillRect.mock.calls).toEqual([
      [383, 0, 1, 144],
      [192, 192, 4, 96],
    ]);
  });

  it("scales free text and callout labels with the same physical units", async () => {
    const fonts: number[] = [];
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      translate: vi.fn(),
      rotate: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      fill: vi.fn(),
      closePath: vi.fn(),
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      fillText() {
        fonts.push(Number.parseFloat(ctx.font));
      },
    } as unknown as CanvasRenderingContext2D;
    const labels = [
      mark({ type: "freeText", text: "A", fontSize: 14 }),
      mark({ type: "callout", text: "B", anchor: { x: 0, y: 0 }, knee: { x: 0.2, y: 0.1 } }),
    ];
    await drawAnnotationsOnCanvas(ctx, labels, 600, 800, 0, 2);
    await drawAnnotationsOnCanvas(ctx, labels, 600, 450, 90, 1.5);
    expect(fonts).toEqual([28, 26, 21, 19.5]);
    expect(ctx.clip).toHaveBeenCalledTimes(4);
    expect(ctx.rect).toHaveBeenCalledWith(62, 162, 296, 76);
  });

  it.each([
    [0, 600, 800, 60, 160],
    [90, 800, 600, 640, 60],
    [180, 600, 800, 540, 640],
    [270, 800, 600, 160, 540],
  ] as const)("rotates the text and its clip together at %i degrees", async (angle, w, h, x, y) => {
    const { ctx, spy } = textCanvas();
    const text = mark({ type: "freeText", text: "WIDE WORDS\n  한글\n\nTEST", fontSize: 14 });
    text.rect = { ...text.rect, width: 0.25, height: 0.25 };
    await drawAnnotationsOnCanvas(ctx, [text], w, h, angle, 2);
    expect(spy.translate).toHaveBeenCalledExactlyOnceWith(x, y);
    expect(spy.rotate).toHaveBeenCalledExactlyOnceWith((angle * Math.PI) / 180);
    expect(spy.translate).toHaveBeenCalledBefore(spy.rotate);
    expect(spy.rotate).toHaveBeenCalledBefore(spy.rect);
    expect(spy.rect).toHaveBeenCalledExactlyOnceWith(2, 2, 146, 196);
    expect(spy.clip).toHaveBeenCalledBefore(spy.fillText);
    expect(ctx.font).toBe(
      '28px Helvetica, Arial, "Noto Sans KR", "Apple SD Gothic Neo", sans-serif',
    );
    expect(ctx.textAlign).toBe("left");
    expect(ctx.textBaseline).toBe("alphabetic");
    // A 75 pt box wraps the words, preserves indentation and leaves an empty row.
    expect(spy.fillText.mock.calls.map(([line, left]) => [line, left])).toEqual([
      ["WIDE", 10],
      ["WORDS", 10],
      ["  한글", 10],
      ["TEST", 10],
    ]);
    for (const [i, baseline] of [32.04, 67.04, 104, 172.04].entries()) {
      expect(spy.fillText.mock.calls[i][2]).toBeCloseTo(baseline);
    }
  });

  it.each([
    [0, 320, 500, 2, 48, 0, "0.050"],
    [90, 1600, 1200, 2, 96, 0.25, "0.250"],
    [180, 2700, 3000, 2, 144, 1.2, "1.000"],
    [270, 600, 450, 1.5, 36, 0.41, "0.410"],
  ] as const)(
    "centers one watermark line and combines its angle with %i degrees",
    async (angle, w, h, scale, size, opacity, alpha) => {
      const { ctx, spy } = textCanvas();
      const label = mark({
        type: "watermark",
        text: "  DRAFT  \r\n\t 검토용 ",
        rotationDeg: -35,
        opacity,
      });
      await drawAnnotationsOnCanvas(ctx, [label], w, h, angle, scale);
      // The old, off-center annotation rectangle must not position a page watermark.
      expect(spy.translate).toHaveBeenCalledExactlyOnceWith(w / 2, h / 2);
      expect(spy.translate).toHaveBeenCalledBefore(spy.rotate);
      expect(spy.rotate).toHaveBeenCalledExactlyOnceWith(((angle - 35) * Math.PI) / 180);
      expect(ctx.font).toBe(
        `700 ${size}px Helvetica, Arial, "Noto Sans KR", "Apple SD Gothic Neo", sans-serif`,
      );
      expect(ctx.fillStyle).toBe(`rgba(2, 98, 50, ${alpha})`);
      expect(ctx.textAlign).toBe("center");
      expect(ctx.textBaseline).toBe("middle");
      expect(spy.fillText).toHaveBeenCalledExactlyOnceWith("DRAFT 검토용", 0, 0);
      expect(spy.restore).toHaveBeenCalledTimes(1);
    },
  );
});
