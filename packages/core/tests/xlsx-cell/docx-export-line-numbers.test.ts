import { afterEach, describe, expect, it, vi } from "vitest";
import { pushLineNumbersPdf } from "../../src/adapters/docx/docx-pdf-images.js";

const line = { x: 90, y: 100, width: 100, height: 16, lineNumber: 7, runs: [] };
const setup = { marginLeft: 72, lineNumbering: { distance: 18 } };

function drawn() {
  const cmds: string[] = [];
  const sink = { pageXObjects: [] as string[], addStreamObj: () => 9 };
  pushLineNumbersPdf(cmds, { height: 800, lines: [line as never] }, setup, sink);
  return { pdf: cmds.join("\n"), objects: sink.pageXObjects };
}

afterEach(() => vi.unstubAllGlobals());

describe("#3560 line numbers in a PDF exported from DOCX", () => {
  it("are pictures, which a search and a copy leave out", () => {
    vi.stubGlobal(
      "OffscreenCanvas",
      class {
        getContext = () => ({
          scale: () => {},
          measureText: (text: string) => ({ width: text.length * 5 }),
          fillText: () => {},
          getImageData: (_x: number, _y: number, w: number, h: number) => ({
            data: new Uint8ClampedArray(w * h * 4),
          }),
        });
      },
    );
    const { pdf, objects } = drawn();
    expect(pdf).toMatch(/ cm \/Ln0 Do Q/);
    expect(pdf).not.toContain(" Tj");
    expect(objects).toEqual(["/Ln0 9 0 R"]);
  });

  it("are written as text where nothing can draw them", () => {
    expect(drawn().pdf).toContain("(7) Tj");
  });
});
