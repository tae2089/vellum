import { describe, expect, it } from "vitest";
import {
  Model3dDocumentAdapter,
  parseObjMesh,
  parseStlMesh,
} from "../src/adapters/extension-plugins.js";

describe("Phase 34.4 — 3D OBJ/STL mesh parsing & preview adapter", () => {
  it("parses Wavefront OBJ quads via fan triangulation", () => {
    const obj = ["v 0 0 0", "v 1 0 0", "v 1 1 0", "v 0 1 0", "f 1/1/1 2/2/1 3/3/1 4/4/1"].join(
      "\n",
    );
    const mesh = parseObjMesh(obj);
    expect(mesh.vertices).toHaveLength(4);
    expect(mesh.faces).toEqual([
      [0, 1, 2],
      [0, 2, 3],
    ]);
    expect(mesh.center).toEqual([0.5, 0.5, 0]);
  });

  it("parses both ASCII and binary STL meshes and loads via Model3dDocumentAdapter", async () => {
    const asciiStl = `solid tri
      facet normal 0 0 1
        outer loop
          vertex 0 0 0
          vertex 2 0 0
          vertex 0 2 0
        endloop
      endfacet
    endsolid tri`;
    expect(parseStlMesh(asciiStl).faces).toHaveLength(1);

    const bin = new Uint8Array(84 + 50);
    const dv = new DataView(bin.buffer);
    dv.setUint32(80, 1, true);
    dv.setFloat32(84 + 12, 1, true);
    dv.setFloat32(84 + 28, 1, true);
    dv.setFloat32(84 + 44, 1, true);
    const parsedBin = parseStlMesh(bin);
    expect(parsedBin.faces).toHaveLength(1);
    expect(parsedBin.vertices).toHaveLength(3);

    const adapter = new Model3dDocumentAdapter();
    expect(adapter.canHandle("model/stl", "part.stl")).toBe(true);
    const info = await adapter.load(
      { bytes: bin, fileName: "part.stl", mimeType: "model/stl" },
      {},
    );
    expect(info.pageCount).toBe(1);
    expect(adapter.getMesh()?.faces).toHaveLength(1);
  });
});
