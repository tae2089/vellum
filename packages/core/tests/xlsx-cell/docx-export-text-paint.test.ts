import { afterEach, describe, expect, it, vi } from "vitest";
import { emitMixedPdfText, type PdfExportCtx } from "../../src/adapters/docx/docx-pdf-text.js";

const style = { fontSize: 12, color: "#ff0000", fontFamily: "sans-serif" };
const gradient = {
  angle: 0,
  stops: [
    { at: 0, color: "#ff0000" },
    { at: 1, color: "#0000ff" },
  ],
};

function written(extra: object) {
  const painted: unknown[] = [];
  vi.stubGlobal(
    "OffscreenCanvas",
    class {
      getContext = () => ({
        scale: () => {},
        set fillStyle(value: unknown) {
          painted.push(value);
        },
        createLinearGradient: () => ({ addColorStop: () => {}, kind: "gradient" }),
        measureText: (text: string) => ({ width: text.length * 6 }),
        fillText: () => {},
        getImageData: (_x: number, _y: number, w: number, h: number) => ({
          data: new Uint8ClampedArray(w * h * 4),
        }),
      });
    },
  );
  const cmds: string[] = [];
  const ctx = {
    ttf: null,
    useCanvasRaster: true,
    pageXObjects: [],
    rasterCounter: 0,
    missingChars: new Set<string>(),
    addStreamObj: () => 1,
  } as unknown as PdfExportCtx;
  const run = { text: "ABC", x: 0, width: 18, style: { ...style, ...extra } };
  emitMixedPdfText(cmds, "ABC", run as never, 0, 0, 12, "#ff0000", ctx);
  return { pdf: cmds.join("\n"), painted };
}

afterEach(() => vi.unstubAllGlobals());

describe("#3720 gradient and see-through text in a PDF exported from DOCX", () => {
  it("paints Latin letters as a picture with the gradient, keeping searchable text", () => {
    const { pdf, painted } = written({ textGradient: gradient });
    expect(painted[0]).toMatchObject({ kind: "gradient" });
    expect(pdf).toMatch(/\/Gl0 Do Q/);
    expect(pdf).toContain("3 Tr");
  });

  it("keeps the transparency of an eight digit colour", () => {
    expect(written({ textFillColor: "#00ff0080" }).painted[0]).toBe("#00ff0080");
  });

  it("writes ordinary text as text", () => {
    const { pdf, painted } = written({ textFillColor: "#00ff00" });
    expect(painted).toHaveLength(0);
    expect(pdf).toContain("(ABC) Tj");
    expect(pdf).not.toContain(" Do ");
  });
});
