import type { Mesh3d, TriFace } from "../../src/adapters/model3d-adapter.js";
import { assertStreamParity } from "./stream-parity.js";

const truncatedWarning = "3D OBJ truncated to fit streaming memory budget.";

function snapshot(mesh: Mesh3d) {
  return {
    vertices: mesh.vertices,
    faces: mesh.faces,
    center: mesh.center,
    radius: mesh.radius,
    warnings: mesh.warnings ?? [],
  };
}

function faceKey([a, b, c]: TriFace): string {
  // Triangle order can change by rotation while winding is preserved.
  const first = `${a},${b},${c}`;
  const second = `${b},${c},${a}`;
  const third = `${c},${a},${b}`;
  return first <= second && first <= third ? first : second <= third ? second : third;
}

/** Checks the subset represented by the OBJ stream's retained vertex prefix. */
function assertRetainedFaces(buffered: Mesh3d, streamed: Mesh3d): void {
  const remaining = new Map<string, number>();
  for (const face of buffered.faces) {
    const key = faceKey(face);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  for (const [index, face] of streamed.faces.entries()) {
    const invalid = face.findIndex(
      (vertex) => !Number.isSafeInteger(vertex) || vertex < 0 || vertex >= streamed.vertices.length,
    );
    if (invalid !== -1) {
      throw new Error(`$.faces[${index}][${invalid}] references an invalid retained vertex.`);
    }
    const key = faceKey(face);
    const count = remaining.get(key) ?? 0;
    if (count === 0) {
      throw new Error(
        `$.faces[${index}] has no remaining source face with the same vertex references.`,
      );
    }
    remaining.set(key, count - 1);
  }
}

export function assertObjStreamParity(
  buffered: Mesh3d,
  streamed: Mesh3d,
  mode: "complete" | "capped" = "complete",
): void {
  if (mode === "complete") {
    assertStreamParity(snapshot(buffered), snapshot(streamed));
    return;
  }
  if (!streamed.warnings?.includes(truncatedWarning)) {
    throw new Error("Capped OBJ output must report the streaming budget warning.");
  }
  assertStreamParity(
    { vertices: buffered.vertices.slice(0, streamed.vertices.length) },
    { vertices: streamed.vertices },
  );
  assertRetainedFaces(buffered, streamed);
}
