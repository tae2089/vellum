import { expect, test } from "vitest";
import { parseStlMesh } from "../src/adapters/model3d-parsers.js";

const enc = new TextEncoder();
const head = "solid long\n";
const facet =
  "facet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid long\n";

test.each([511, 512, 513, head.length + 510, 8192])(
  "#4118 parses ASCII STL bytes whose first facet starts at byte %i",
  (offset) => {
    const text = head + " ".repeat(offset - head.length) + facet;
    expect(parseStlMesh(enc.encode(text))).toEqual(parseStlMesh(text));
    expect(parseStlMesh(enc.encode(text)).faces).toEqual([[0, 1, 2]]);
  },
);

test("#4118 keeps binary framing authoritative for a solid header containing ASCII syntax", () => {
  const bytes = new Uint8Array(134);
  bytes.set(enc.encode("solid misleading\nfacet normal 0 0 1\n"));
  const view = new DataView(bytes.buffer);
  view.setUint32(80, 1, true);
  view.setFloat32(84 + 24, 1, true);
  view.setFloat32(84 + 40, 1, true);

  expect(parseStlMesh(bytes).vertices).toEqual([
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
  ]);
  expect(() => parseStlMesh(bytes.subarray(0, 94))).toThrow(
    "Corrupted or truncated binary STL file (expected 134 bytes, got 94).",
  );
});

test("#4118 checks byte and geometry limits for padded text", () => {
  const text = enc.encode(head + " ".repeat(510) + facet);
  expect(() => parseStlMesh(text, { maxBytes: text.length - 1 })).toThrow(/exceeds limit/i);
  expect(() => parseStlMesh(text, { maxVertices: 2 })).toThrow(/vertex count \(3\) exceeds limit/i);
});
