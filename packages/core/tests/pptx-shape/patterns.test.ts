import { expect, it, vi } from "vitest";
import { resolvePatternFillStyle } from "../../src/adapters/pptx/pptx-color-utils.js";

const presets = [
  "pct5",
  "pct10",
  "pct20",
  "pct25",
  "pct30",
  "pct40",
  "pct50",
  "pct60",
  "pct70",
  "pct75",
  "pct80",
  "pct90",
  "horz",
  "vert",
  "ltHorz",
  "ltVert",
  "dkHorz",
  "dkVert",
  "narHorz",
  "narVert",
  "dashHorz",
  "dashVert",
  "cross",
  "dnDiag",
  "upDiag",
  "ltDnDiag",
  "ltUpDiag",
  "dkDnDiag",
  "dkUpDiag",
  "wdDnDiag",
  "wdUpDiag",
  "dashDnDiag",
  "dashUpDiag",
  "diagCross",
  "smCheck",
  "lgCheck",
  "smGrid",
  "lgGrid",
  "dotGrid",
  "smConfetti",
  "lgConfetti",
  "horzBrick",
  "diagBrick",
  "solidDmnd",
  "openDmnd",
  "dotDmnd",
  "plaid",
  "sphere",
  "weave",
  "divot",
  "shingle",
  "wave",
  "trellis",
  "zigZag",
];

it("#2801 draws a distinct tile for each DrawingML pattern preset", () => {
  const shapes = new Set<string>();
  for (const preset of presets) {
    const trace = vi.fn();
    const ctx = { fillRect: trace, beginPath: trace, moveTo: trace, lineTo: trace, stroke: trace };
    const tile = { width: 0, height: 0, getContext: () => ctx };
    vi.stubGlobal("document", { createElement: () => tile });
    try {
      const output = { createPattern: vi.fn(() => ({})) } as unknown as CanvasRenderingContext2D;
      resolvePatternFillStyle(
        output,
        { preset, fgColor: "#c00000", bgColor: "#fff2cc" },
        "#ffffff",
      );
      shapes.add(JSON.stringify([tile.width, tile.height, trace.mock.calls]));
    } finally {
      vi.unstubAllGlobals();
    }
  }
  expect(shapes.size).toBe(presets.length);
});
