import { describe, expect, it } from "vitest";
import { renderPptxSlideToCanvas } from "../../src/adapters/pptx/pptx-renderer.js";

/** Records the clip rule and whether each fill or stroke casts a shadow. */
const paint = async (fill: object) => {
  const calls: string[] = [];
  const target: Record<string, unknown> = {
    shadowColor: "",
    clip: (rule?: string) => calls.push(`clip ${rule ?? ""}`.trim()),
    fill: () => calls.push(target.shadowColor ? "fill+shadow" : "fill"),
    stroke: () => calls.push(target.shadowColor ? "stroke+shadow" : "stroke"),
    save: () => {
      saved.push(target.shadowColor);
    },
    restore: () => {
      target.shadowColor = saved.pop();
    },
  };
  const saved: unknown[] = [];
  const ctx = new Proxy(target, {
    get: (object, key) => (key in object ? object[key as string] : () => {}),
  });
  const canvas = { width: 0, height: 0, style: {}, getContext: () => ctx };
  const shape = { x: 0, y: 0, width: 100, height: 50, paragraphs: [], strokeColor: "#000000" };
  const shadow = { color: "#ff0000", offsetX: 5, offsetY: 5, blur: 0 };
  const slide = {
    textBoxes: [{ ...shape, ...fill, shadow }],
    images: [],
    tables: [],
    backgroundColor: "#ffffff",
  };
  await renderPptxSlideToCanvas(
    slide as never,
    { slideWidthPt: 720, slideHeightPt: 405, media: new Map() } as never,
    canvas as unknown as HTMLCanvasElement,
    { scale: 1, devicePixelRatio: 1 },
    new Map(),
  );
  return calls;
};

describe("PPTX outline shadow of a filled shape #2749", () => {
  it("is painted outside the outline only, then the shape without it", async () => {
    expect(await paint({ fillColor: "#ffffff" })).toEqual([
      "clip evenodd",
      "fill+shadow",
      "stroke+shadow",
      "fill",
      "stroke",
    ]);
  });

  it("clips each overlapping path on its own #3488", async () => {
    const path = {
      w: 10,
      h: 10,
      fill: "norm",
      stroke: false,
      commands: [{ type: "moveTo", x: 0, y: 0 }, { type: "lnTo", x: 10, y: 10 }, { type: "close" }],
    };
    const calls = await paint({ fillColor: "#ffffff", customGeom: { paths: [path, path] } });
    expect(calls.filter((call) => call === "clip evenodd")).toHaveLength(2);
  });

  it("stays as it was on a shape without a fill", async () => {
    expect(await paint({})).toEqual(["stroke+shadow"]);
  });
});
