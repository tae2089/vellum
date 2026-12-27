import { documentWarnings } from "../document-warnings.js";
import { VellumError } from "../errors.js";
import type { RgbColor, TriFace, Vec3 } from "./model3d-adapter.js";
import {
  type GltfAccessorLike,
  type GltfBufferViewLike,
  readGltfIndices,
  readGltfPositions,
} from "./model3d-gltf-accessors.js";
import { type GltfMaterial, resolvePrimitiveMaterialColor } from "./model3d-gltf-material.js";
import {
  assert3dLimits,
  type GltfNode,
  IDENTITY_MAT4,
  MAX_3D_FACES,
  type Mat4,
  multiplyMat4,
  nodeLocalMatrix,
  transformVec3,
} from "./model3d-transform.js";

/** Maximum total glTF scene nodes visited during traversal (including empty nodes, #1285). */
export const MAX_GLTF_NODE_VISITS = 10_000;
/** Maximum glTF scene graph nesting depth (#1285). */
export const MAX_GLTF_NODE_DEPTH = 64;

const MODE_TRIANGLES = 4;
const MODE_TRIANGLE_STRIP = 5;
const MODE_TRIANGLE_FAN = 6;

export interface GltfPrimitive {
  attributes?: Record<string, number>;
  indices?: number;
  mode?: number;
  material?: number;
}

export interface GltfSceneDocument {
  bufferViews?: GltfBufferViewLike[];
  accessors?: GltfAccessorLike[];
  materials?: GltfMaterial[];
  textures?: unknown[];
  meshes?: Array<{ primitives?: GltfPrimitive[] }>;
  nodes?: GltfNode[];
  scene?: number;
  scenes?: Array<{ nodes?: number[] }>;
}

export interface GltfMeshParts {
  vertices: Vec3[];
  faces: TriFace[];
  faceColors?: Array<RgbColor | undefined>;
  warnings: Set<string>;
}

interface TraversalState {
  visiting: Set<number>;
  visited: Set<number>;
  visitedCount: number;
}

function pushCheckedTriangle(
  parts: GltfMeshParts,
  base: number,
  count: number,
  a: number,
  b: number,
  c: number,
  faceColor: RgbColor | undefined,
): void {
  if (a < 0 || b < 0 || c < 0 || Math.max(a, b, c) >= count) {
    parts.warnings.add(documentWarnings.gltfGeometry);
    return;
  }
  if (parts.faces.length >= MAX_3D_FACES) {
    assert3dLimits(0, parts.vertices.length, parts.faces.length + 1);
  }
  parts.faces.push([base + a, base + b, base + c]);
  if (parts.faceColors) parts.faceColors.push(faceColor);
}

function appendTriangleSequence(
  parts: GltfMeshParts,
  mode: number,
  indices: readonly number[] | null,
  vertexCount: number,
  base: number,
  faceColor: RgbColor | undefined,
): void {
  const len = indices ? indices.length : vertexCount;
  const at = (i: number) => (indices ? (indices[i] ?? vertexCount) : i);
  if (mode === MODE_TRIANGLES) {
    if (len % 3) parts.warnings.add(documentWarnings.gltfGeometry);
    for (let i = 0; i + 2 < len; i += 3) {
      pushCheckedTriangle(parts, base, vertexCount, at(i), at(i + 1), at(i + 2), faceColor);
    }
    return;
  }
  if (len < 3) {
    if (len > 0 || !indices) parts.warnings.add(documentWarnings.gltfGeometry);
    return;
  }
  if (mode === MODE_TRIANGLE_STRIP) {
    for (let i = 0; i + 2 < len; i++) {
      const a = at(i);
      const b = at(i + 1);
      const c = at(i + 2);
      // Preserve consistent front-face winding by swapping the first two vertices on odd steps.
      if (i % 2 === 0) pushCheckedTriangle(parts, base, vertexCount, a, b, c, faceColor);
      else pushCheckedTriangle(parts, base, vertexCount, b, a, c, faceColor);
    }
    return;
  }
  // MODE_TRIANGLE_FAN
  const pivot = at(0);
  for (let i = 1; i + 1 < len; i++) {
    pushCheckedTriangle(parts, base, vertexCount, pivot, at(i), at(i + 1), faceColor);
  }
}

function isSupportedTriangleMode(mode: number): boolean {
  return mode === MODE_TRIANGLES || mode === MODE_TRIANGLE_STRIP || mode === MODE_TRIANGLE_FAN;
}

function appendPrimitiveFaces(
  prim: GltfPrimitive,
  mode: number,
  vertexCount: number,
  baseVertex: number,
  doc: GltfSceneDocument,
  buffers: readonly Uint8Array[],
  parts: GltfMeshParts,
  faceColor: RgbColor | undefined,
): void {
  if (prim.indices === undefined) {
    appendTriangleSequence(parts, mode, null, vertexCount, baseVertex, faceColor);
    return;
  }
  const idxAcc = (doc.accessors ?? [])[prim.indices];
  const indices = idxAcc ? readGltfIndices(idxAcc, doc.bufferViews ?? [], buffers) : [];
  if (!indices.length || indices.length !== idxAcc?.count) {
    parts.warnings.add(documentWarnings.gltfGeometry);
  }
  appendTriangleSequence(parts, mode, indices, vertexCount, baseVertex, faceColor);
}

export function appendGltfPrimitive(
  prim: GltfPrimitive,
  doc: GltfSceneDocument,
  buffers: readonly Uint8Array[],
  parts: GltfMeshParts,
  worldMatrix: Mat4,
): void {
  const mode = prim.mode ?? MODE_TRIANGLES;
  if (!isSupportedTriangleMode(mode)) {
    // Do not synthesize fake triangles for POINTS (0), LINES (1), LINE_LOOP (2), LINE_STRIP (3), etc.
    parts.warnings.add(documentWarnings.gltfGeometry);
    return;
  }
  const posIdx = prim.attributes?.POSITION;
  const posAcc = posIdx === undefined ? undefined : (doc.accessors ?? [])[posIdx];
  if (!posAcc) {
    parts.warnings.add(documentWarnings.gltfGeometry);
    return;
  }
  const faceColor = resolvePrimitiveMaterialColor(prim.material, doc.materials, parts.warnings);
  const baseVertex = parts.vertices.length;
  const pts = readGltfPositions(posAcc, doc.bufferViews ?? [], buffers);
  if (pts.length !== posAcc.count || !pts.length) {
    parts.warnings.add(documentWarnings.gltfGeometry);
  }
  // Push iteratively to avoid call-stack overflow on large meshes (300k+ verts, #805).
  for (const pt of pts) {
    parts.vertices.push(worldMatrix === IDENTITY_MAT4 ? pt : transformVec3(pt, worldMatrix));
  }
  assert3dLimits(0, parts.vertices.length, parts.faces.length);
  appendPrimitiveFaces(prim, mode, pts.length, baseVertex, doc, buffers, parts, faceColor);
  assert3dLimits(0, parts.vertices.length, parts.faces.length);
}

function assertValidNodeIndex(nodeIndex: number, nodeCount: number, context: string): void {
  if (!Number.isInteger(nodeIndex) || nodeIndex < 0 || nodeIndex >= nodeCount) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `Invalid glTF node index ${nodeIndex} in ${context}.`,
    );
  }
}

function resolveOrphanRootNodes(nodes: readonly GltfNode[]): number[] {
  const childSet = new Set<number>();
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (!node || typeof node !== "object") {
      throw new VellumError("DOCUMENT_OPEN_FAILED", `Invalid glTF node entry at index ${i}.`);
    }
    if (node.children === undefined) continue;
    if (!Array.isArray(node.children)) {
      throw new VellumError(
        "DOCUMENT_OPEN_FAILED",
        `Invalid glTF node children array at index ${i}.`,
      );
    }
    for (const childIdx of node.children) {
      assertValidNodeIndex(childIdx, nodes.length, `node ${i}.children`);
      childSet.add(childIdx);
    }
  }
  const roots = nodes.map((_n, i) => i).filter((i) => !childSet.has(i));
  if (nodes.length > 0 && roots.length === 0) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "glTF scene contains a cyclic node reference.");
  }
  return roots;
}

export function resolveGltfRootNodes(doc: GltfSceneDocument, warnings: Set<string>): number[] {
  if (doc.scenes !== undefined) {
    if (!Array.isArray(doc.scenes)) {
      throw new VellumError("DOCUMENT_OPEN_FAILED", "Invalid glTF scenes array.");
    }
    const sceneIdx = doc.scene ?? 0;
    if (!Number.isInteger(sceneIdx) || sceneIdx < 0 || sceneIdx >= doc.scenes.length) {
      warnings.add(documentWarnings.gltfGeometry);
      return [];
    }
    const activeScene = doc.scenes[sceneIdx];
    if (!activeScene || typeof activeScene !== "object") {
      warnings.add(documentWarnings.gltfGeometry);
      return [];
    }
    if (activeScene.nodes === undefined) return [];
    if (!Array.isArray(activeScene.nodes)) {
      throw new VellumError(
        "DOCUMENT_OPEN_FAILED",
        `Invalid glTF scene nodes array at scene ${sceneIdx}.`,
      );
    }
    // Honor empty selected scenes strictly; never fall back to nodes from other scenes (#1230).
    return activeScene.nodes;
  }
  return resolveOrphanRootNodes(doc.nodes ?? []);
}

function visitGltfNode(
  nodeIndex: number,
  depth: number,
  parentMatrix: Mat4,
  doc: GltfSceneDocument,
  buffers: readonly Uint8Array[],
  parts: GltfMeshParts,
  state: TraversalState,
): void {
  const nodes = doc.nodes ?? [];
  assertValidNodeIndex(nodeIndex, nodes.length, "scene graph");
  if (depth > MAX_GLTF_NODE_DEPTH) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `glTF scene node nesting depth exceeds limit (${MAX_GLTF_NODE_DEPTH}).`,
    );
  }
  // Count every visited node, including empty transform nodes with no mesh (#1285).
  state.visitedCount += 1;
  if (state.visitedCount > MAX_GLTF_NODE_VISITS) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `glTF scene node visit count exceeds limit (${MAX_GLTF_NODE_VISITS}).`,
    );
  }
  if (state.visiting.has(nodeIndex)) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `glTF scene contains a cyclic node reference at index ${nodeIndex}.`,
    );
  }
  if (state.visited.has(nodeIndex)) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `glTF scene node ${nodeIndex} is referenced more than once.`,
    );
  }
  const node = nodes[nodeIndex];
  if (!node || typeof node !== "object") {
    throw new VellumError("DOCUMENT_OPEN_FAILED", `Invalid glTF node entry at index ${nodeIndex}.`);
  }
  state.visiting.add(nodeIndex);
  state.visited.add(nodeIndex);

  const world = multiplyMat4(parentMatrix, nodeLocalMatrix(node));
  if (node.mesh !== undefined) {
    const mesh = doc.meshes?.[node.mesh];
    if (!mesh?.primitives?.length) parts.warnings.add(documentWarnings.gltfGeometry);
    for (const prim of mesh?.primitives ?? []) {
      appendGltfPrimitive(prim, doc, buffers, parts, world);
    }
  }
  if (node.children !== undefined) {
    if (!Array.isArray(node.children)) {
      throw new VellumError(
        "DOCUMENT_OPEN_FAILED",
        `Invalid glTF node children array at index ${nodeIndex}.`,
      );
    }
    for (const childIdx of node.children) {
      visitGltfNode(childIdx, depth + 1, world, doc, buffers, parts, state);
    }
  }
  state.visiting.delete(nodeIndex);
}

/** Traverses a glTF document's active scene (or meshes if no nodes exist) with strict caps. */
export function populateGltfMeshParts(
  doc: GltfSceneDocument,
  buffers: readonly Uint8Array[],
  parts: GltfMeshParts,
): void {
  if (doc.nodes && doc.nodes.length > 0) {
    const state: TraversalState = {
      visiting: new Set<number>(),
      visited: new Set<number>(),
      visitedCount: 0,
    };
    for (const rootIdx of resolveGltfRootNodes(doc, parts.warnings)) {
      visitGltfNode(rootIdx, 0, IDENTITY_MAT4, doc, buffers, parts, state);
    }
    return;
  }
  for (const mesh of doc.meshes ?? []) {
    if (!mesh.primitives?.length) parts.warnings.add(documentWarnings.gltfGeometry);
    for (const prim of mesh.primitives ?? []) {
      appendGltfPrimitive(prim, doc, buffers, parts, IDENTITY_MAT4);
    }
  }
}
