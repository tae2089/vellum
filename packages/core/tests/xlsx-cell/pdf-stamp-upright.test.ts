import { describe, expect, it, vi } from "vitest";
import { buildUpright } from "../../src/worker/pdfium-annot-upright.js";

const frame = vi.hoisted(() => ({ width: 120, height: 30, cx: 200, cy: 300, cos: 1, sin: 0 }));
vi.mock("../../src/worker/pdfium-display-frame.js", () => ({ displayFrame: () => frame }));

const box = { left: 140, bottom: 285, right: 260, top: 315 };
const page = { pageIndex: 0, width: 600, height: 500, rotation: 0 };
const rect = { x: 0.1, y: 0.1, width: 0.2, height: 0.06 };

function run(cos: number, sin: number) {
  Object.assign(frame, { cos, sin });
  const transform = vi.fn();
  const build = vi.fn(() => [7, 8]);
  // biome-ignore lint/style/useNamingConvention: External PDFium C ABI symbol
  const module = { _FPDFPageObj_Transform: transform } as unknown as Parameters<
    typeof buildUpright
  >[0];
  expect(buildUpright(module, 1, page as never, rect, box, build)).toEqual([7, 8]);
  return { transform, build };
}

describe("#3473 a stamp on a turned page", () => {
  it("is built in a box of the size it is seen at, then turned into place", () => {
    const { transform, build } = run(0, 1);
    expect(build).toHaveBeenCalledWith({ left: -60, bottom: -15, right: 60, top: 15 });
    expect(transform.mock.calls).toEqual([
      [7, 0, 1, -1, 0, 200, 300],
      [8, 0, 1, -1, 0, 200, 300],
    ]);
  });

  it("is built where it is on a page that is not turned", () => {
    const { transform, build } = run(1, 0);
    expect(build).toHaveBeenCalledWith(box);
    expect(transform).not.toHaveBeenCalled();
  });

  it("is turned on an upside-down page too", () => {
    expect(run(-1, 0).transform).toHaveBeenCalledTimes(2);
  });
});
