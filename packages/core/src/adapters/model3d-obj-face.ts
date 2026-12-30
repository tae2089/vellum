import { VellumError } from "../errors.js";
import type { TriFace, Vec3 } from "./model3d-adapter.js";
import type { ObjVertexIndices } from "./model3d-obj-index.js";
import { readObjTokenEnd, skipObjWhitespace } from "./model3d-obj-vertex.js";
import { triangulatePolygon3d } from "./model3d-transform.js";

/** Resolves a face as a unit and enforces its vertex budget even for invalid references. */
export function parseObjFaceIndices(
  line: string,
  afterCommandPos: number,
  vertexIndices: ObjVertexIndices,
  maxObjFaceVertices: number,
): number[] | undefined {
  const indices: number[] = [];
  let valid = true;
  let tokenCount = 0;
  let pos = skipObjWhitespace(line, afterCommandPos);
  while (pos < line.length) {
    const end = readObjTokenEnd(line, pos);
    tokenCount += 1;
    if (tokenCount > maxObjFaceVertices) {
      throw new VellumError(
        "DOCUMENT_OPEN_FAILED",
        `OBJ face vertex count exceeds limit (${maxObjFaceVertices}).`,
      );
    }
    const resolved = vertexIndices.resolve(line.slice(pos, end));
    if (resolved !== undefined) indices.push(resolved);
    else valid = false;
    pos = skipObjWhitespace(line, end);
  }
  return valid ? indices : undefined;
}

/** Triangulates an OBJ polygon into mesh vertex indices with the shared ear-clipper (#867). */
export function triangulateObjFace(
  vertices: readonly Vec3[],
  indices: readonly number[],
): TriFace[] {
  if (indices.length === 3) {
    const [a, b, c] = indices;
    return a !== undefined && b !== undefined && c !== undefined ? [[a, b, c]] : [];
  }
  const points: Vec3[] = [];
  for (const index of indices) {
    const point = vertices[index];
    if (!point) return [];
    points.push(point);
  }
  const triangles: TriFace[] = [];
  for (const [ti, tj, tk] of triangulatePolygon3d(points)) {
    const a = indices[ti];
    const b = indices[tj];
    const c = indices[tk];
    if (a !== undefined && b !== undefined && c !== undefined) triangles.push([a, b, c]);
  }
  return triangles;
}
