import { describe, expect, it } from "vitest";
import { compareLosslessPages } from "./pdf-lossless-comparison.js";

function frame(width = 3, height = 2, rotation = 0) {
  return { width, height, rotation, rgba: new Uint8Array(width * height * 4).fill(80) };
}

type RenderedPage = ReturnType<typeof frame>;

function source(...pages: (RenderedPage | null)[]) {
  return {
    pageCount: pages.length,
    async render(index: number) {
      const page = pages[index];
      if (!page) throw new Error();
      return page;
    },
  };
}

const statuses = new Set(["match", "missing", "geometry", "unrenderable", "different"]);

// Check the shape before passing a projection to Vitest. An unexpected field,
// renderer error or buffer must never appear in an assertion diff.
async function compare(left: ReturnType<typeof source>, right: ReturnType<typeof source>) {
  const rows = await compareLosslessPages(left, right).catch(() => {
    throw new Error("The page comparison rejected instead of returning a summary.");
  });
  for (const row of rows) {
    expect(Object.keys(row).sort().join() === "changedPixels,page,status,totalPixels").toBe(true);
    expect(statuses.has(row.status)).toBe(true);
    expect(Number.isInteger(row.page)).toBe(true);
    expect(row.changedPixels === null || Number.isInteger(row.changedPixels)).toBe(true);
    expect(row.totalPixels === null || Number.isInteger(row.totalPixels)).toBe(true);
  }
  return rows.map(({ page, status, changedPixels, totalPixels }) => [
    page,
    status,
    changedPixels,
    totalPixels,
  ]);
}

describe("lossless PDF page comparisons (#1147)", () => {
  it("compares independent equal renders and counts pixels rather than channels", async () => {
    const left = source(frame(), frame(1, 1, 90));
    const right = source(frame(), frame(1, 1, 90));
    expect(await compare(left, right)).toEqual([
      [1, "match", 0, 6],
      [2, "match", 0, 1],
    ]);
  });

  it.each([0, 1, 2, 3])(
    "detects a delta of one in channel %i of the final pixel",
    async (channel) => {
      const edited = frame();
      edited.rgba[edited.rgba.length - 4 + channel] += 1;
      expect(await compare(source(frame()), source(edited))).toEqual([[1, "different", 1, 6]]);
    },
  );

  it("counts each changed pixel once even when multiple channels differ", async () => {
    const edited = frame();
    edited.rgba.fill(79, 0, 4);
    edited.rgba[9] += 1;
    expect(await compare(source(frame()), source(edited))).toEqual([[1, "different", 2, 6]]);
  });

  it("detects swapped pages with identical geometry and continues through the last page", async () => {
    const left = frame();
    const right = frame();
    left.rgba.fill(81);
    right.rgba.fill(81);
    expect(await compare(source(left, frame(), frame()), source(frame(), right, frame()))).toEqual([
      [1, "different", 6, 6],
      [2, "different", 6, 6],
      [3, "match", 0, 6],
    ]);
  });

  it("reports every absent page on either side, without counting it as an empty match", async () => {
    const shorter = source(frame());
    const longer = source(frame(), frame(), frame());
    const expected = [
      [1, "match", 0, 6],
      [2, "missing", null, null],
      [3, "missing", null, null],
    ];
    expect(await compare(shorter, longer)).toEqual(expected);
    expect(await compare(longer, shorter)).toEqual(expected);
    expect(await compare(source(), source())).toEqual([]);
  });

  it("checks shape and rotation even when every rendered byte is equal", async () => {
    const left = source(frame(), frame(), frame(), frame());
    const right = source(frame(2, 3), frame(3, 2, 90), frame(3, 2, 180), frame(3, 2, 270));
    expect(await compare(left, right)).toEqual([
      [1, "geometry", null, null],
      [2, "geometry", null, null],
      [3, "geometry", null, null],
      [4, "geometry", null, null],
    ]);
  });

  it("marks failed renders on either or both sides and still compares later pages", async () => {
    const left = source(null, frame(), null, frame());
    const right = source(frame(), null, null, frame());
    expect(await compare(left, right)).toEqual([
      [1, "unrenderable", null, null],
      [2, "unrenderable", null, null],
      [3, "unrenderable", null, null],
      [4, "match", 0, 6],
    ]);
  });

  it("rejects even one missing byte, including identical short renders", async () => {
    const short = () => {
      const result = frame();
      result.rgba = result.rgba.slice(0, -1);
      return result;
    };
    const left = source(short(), frame(), short());
    const right = source(frame(), short(), short());
    expect(await compare(left, right)).toEqual([
      [1, "unrenderable", null, null],
      [2, "unrenderable", null, null],
      [3, "unrenderable", null, null],
    ]);
  });

  it("does not treat identical empty or fractional raster sizes as a match", async () => {
    const pages = () => source(frame(0, 1), frame(1, 0), frame(1.5, 2));
    expect(await compare(pages(), pages())).toEqual([
      [1, "unrenderable", null, null],
      [2, "unrenderable", null, null],
      [3, "unrenderable", null, null],
    ]);
  });
});
