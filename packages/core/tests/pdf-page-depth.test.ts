import { expect, it } from "vitest";
import { resolveOrderedPageObjNums, resolvePageGeometry } from "../src/form-pdf-geometry.js";
import { resolveOrderedPages } from "../src/searchable-pdf-writer.js";

const limit = expect.objectContaining({
  code: "PDF_STRUCTURE_LIMIT_EXCEEDED",
  details: { limit: 64 },
});

function pageTree(depth: number) {
  const objects = new Map<number, string>([
    [1, "<< /Type /Catalog /Pages % root\n2 0 R >>"],
    [2, "<< /Type /Pages /Kids % page order\n[3 0 R] /MediaBox [0 0 411 599] /Rotate 90 >>"],
    [97, "% ordered pages\n[99 0 R 98 0 R 99 0 R]"],
    [98, `<< /Type /Page /Parent ${depth} 0 R >>`],
    [99, `<< /Type /Page /Parent ${depth} 0 R >>`],
  ]);
  for (let id = 3; id <= depth; id++) {
    const kids = id === depth ? "97 0 R" : `[${id + 1} 0 R]`;
    objects.set(id, `<< /Type /Pages /Parent % parent\n${id - 1} 0 R /Kids ${kids} >>`);
  }
  return objects;
}

it("follows indirect Kids in order once and shares the inherited page geometry at depth 64", () => {
  const objects = pageTree(64);
  expect(resolveOrderedPageObjNums(1, objects)).toEqual([99, 98]);
  const pages = resolveOrderedPages(1, objects);
  expect(pages.map((page) => page.objNum)).toEqual([99, 98]);
  expect(pages[0].geometry).toEqual({ cropBox: [0, 0, 411, 599], rotation: 90 });
  expect(resolvePageGeometry(99, objects, { width: 100, height: 100 })).toEqual({
    box: { x0: 0, y0: 0, width: 411, height: 599 },
    rotate: 90,
  });
});

it("bounds page order and inherited geometry in both directions", () => {
  const objects = pageTree(65);
  expect(() => resolveOrderedPageObjNums(1, objects)).toThrow(limit);
  expect(() => resolveOrderedPages(1, objects)).toThrow(limit);
  expect(() => resolvePageGeometry(99, objects, { width: 100, height: 100 })).toThrow(limit);
});
